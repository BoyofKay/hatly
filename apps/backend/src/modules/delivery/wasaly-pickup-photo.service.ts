import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { BusinessConfigService } from '../business-config/business-config.service';
import { UploadsService } from '../uploads/uploads.service';
import { DriverAuthorizationService } from './driver-authorization.service';

/** At most this many pickup photos per Wasaly part (a retry of an already stored photo is always accepted). */
export const MAX_PICKUP_PHOTOS_PER_PART = 5;

const WASALY_SEGMENT = `group_type::text = 'AD_HOC_SERVICE' AND ad_hoc_service_type_snapshot = 'DELIVER_TO_PLACE'`;

/**
 * F-17 (owner 2026-12-10): the driver photographs a Wasaly item before marking it picked up (Wasaly only, not Hatly requests).
 * The check applies only to Wasaly parts NOT yet picked up, so an order already on the road when this was released is never stuck.
 * Switch: WASALY_PICKUP_PHOTO_REQUIRED (PD-042: unset = off; the driver may still add photos).
 */
@Injectable()
export class WasalyPickupPhotoService {
  constructor(
    private readonly ds: DataSource,
    private readonly driverAuthorization: DriverAuthorizationService,
    private readonly uploads: UploadsService,
    private readonly config: BusinessConfigService,
  ) {}

  async addPhoto(params: { userId: string; deliveryId: string; segmentId: string; photoUrl: string }): Promise<{ segmentId: string; photoCount: number }> {
    const photoUrl = typeof params.photoUrl === 'string' ? params.photoUrl.trim() : '';
    if (!photoUrl || photoUrl.length > 500) {
      throw new BadRequestException({ message: 'Take a photo of the item first.', details: { code: 'PICKUP_PHOTO_MISSING' } });
    }
    const driver = await this.driverAuthorization.getDriverForUser(params.userId);
    const delivery = await this.driverAuthorization.assertOwnsDelivery(driver.id, params.deliveryId);
    // Never trust a client URL: it must be a real upload made by this driver's own account.
    const owned = await this.uploads.findOwnedUrls([photoUrl], params.userId);
    if (!owned.has(photoUrl)) {
      throw new BadRequestException({ message: 'The photo was not uploaded from your account. Take the photo again.', details: { code: 'PICKUP_PHOTO_NOT_OWNED' } });
    }
    return this.ds.transaction(async (m) => {
      // The same order lock as "picked up", so a photo and a pickup of the same part cannot cross.
      const [order] = await m.query(`SELECT id, status::text AS status, created_at FROM orders WHERE id = $1 FOR UPDATE`, [delivery.orderId]);
      if (!order) throw new NotFoundException('Order not found.');
      if (['DELIVERED', 'CANCELLED', 'FAILED_DELIVERY'].includes(order.status)) {
        throw new ConflictException({ message: 'This order is finished; no more pickup photos.', details: { code: 'ORDER_FINISHED' } });
      }
      const [seg] = await m.query(
        `SELECT id, status, picked_up_at, (${WASALY_SEGMENT}) AS is_wasaly FROM order_vendor_segments WHERE id = $1 AND order_id = $2 AND deleted_at IS NULL`,
        [params.segmentId, delivery.orderId],
      );
      if (!seg) throw new BadRequestException({ message: 'This part is not in the order.', details: { code: 'SEGMENT_NOT_IN_ORDER' } });
      if (!seg.is_wasaly) throw new BadRequestException({ message: 'A pickup photo is only taken for a Wasaly request.', details: { code: 'NOT_A_WASALY_PART' } });
      const count = async () => Number((await m.query(`SELECT count(*)::int AS n FROM order_pickup_photos WHERE order_vendor_segment_id = $1 AND photo_url IS NOT NULL`, [seg.id]))[0].n);
      const [same] = await m.query(`SELECT 1 FROM order_pickup_photos WHERE order_vendor_segment_id = $1 AND photo_url = $2`, [seg.id, photoUrl]);
      if (same) return { segmentId: seg.id, photoCount: await count() }; // a retry of a stored photo
      if (seg.status === 'CANCELLED') throw new ConflictException({ message: 'This part was cancelled.', details: { code: 'SEGMENT_CANCELLED' } });
      if (seg.picked_up_at) throw new ConflictException({ message: 'This item is already marked as picked up.', details: { code: 'ALREADY_PICKED_UP' } });
      // A photo proves THIS pickup: not one taken before the order existed, and not one already used elsewhere (another item, or a
      // proof of delivery).
      const [fresh] = await m.query(`SELECT 1 FROM uploads WHERE url = $1 AND created_at >= $2`, [photoUrl, order.created_at]);
      const [reused] = await m.query(
        `SELECT 1 FROM order_pickup_photos WHERE photo_url = $1 UNION ALL SELECT 1 FROM proof_of_deliveries WHERE photo_url = $1 LIMIT 1`,
        [photoUrl],
      );
      if (!fresh || reused) {
        throw new BadRequestException({ message: 'Take a new photo of the item now.', details: { code: 'PICKUP_PHOTO_NOT_NEW' } });
      }
      if ((await count()) >= MAX_PICKUP_PHOTOS_PER_PART) {
        throw new ConflictException({ message: `At most ${MAX_PICKUP_PHOTOS_PER_PART} photos per item.`, details: { code: 'TOO_MANY_PICKUP_PHOTOS' } });
      }
      await m.query(
        `INSERT INTO order_pickup_photos (order_id, order_vendor_segment_id, driver_id, photo_url) VALUES ($1, $2, $3, $4)`,
        [delivery.orderId, seg.id, driver.id, photoUrl],
      );
      return { segmentId: seg.id, photoCount: await count() };
    });
  }

  /**
   * Refuses (409 PICKUP_PHOTO_REQUIRED) when a Wasaly part that is not yet picked up has no photo. `segmentId` limits the check to one
   * part (the per-store "picked up"); without it every part of the order is checked (the whole-order "picked up").
   */
  async assertPhotosTaken(manager: EntityManager | DataSource, orderId: string, segmentId?: string): Promise<void> {
    if (!(await this.config.isWasalyPickupPhotoRequired())) return;
    const rows: Array<{ id: string }> = await manager.query(
      `SELECT s.id FROM order_vendor_segments s
        WHERE s.order_id = $1 AND s.deleted_at IS NULL AND s.status::text <> 'CANCELLED' AND s.picked_up_at IS NULL
          AND s.group_type::text = 'AD_HOC_SERVICE' AND s.ad_hoc_service_type_snapshot = 'DELIVER_TO_PLACE'
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = s.order_id AND o.external_kind IS NOT NULL) -- PD-039: a store's own parcel, no Wasaly photo
          ${segmentId ? 'AND s.id = $2' : ''}
          AND NOT EXISTS (SELECT 1 FROM order_pickup_photos p WHERE p.order_vendor_segment_id = s.id AND p.photo_url IS NOT NULL)`,
      segmentId ? [orderId, segmentId] : [orderId],
    );
    if (rows.length > 0) {
      throw new ConflictException({
        message: 'Take at least one photo of the Wasaly item before marking it picked up. If you cannot see this step, update the Hatly driver app.',
        details: { code: 'PICKUP_PHOTO_REQUIRED', segmentIds: rows.map((r) => r.id) },
      });
    }
  }

  /** Photos per part, for the driver's delivery view and the admin order page. */
  async photosByOrder(manager: EntityManager | DataSource, orderId: string): Promise<Map<string, string[]>> {
    const rows: Array<{ seg: string; url: string }> = await manager.query(
      `SELECT order_vendor_segment_id AS seg, photo_url AS url FROM order_pickup_photos WHERE order_id = $1 AND photo_url IS NOT NULL ORDER BY created_at`,
      [orderId],
    );
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.seg, [...(out.get(r.seg) ?? []), r.url]);
    return out;
  }
}
