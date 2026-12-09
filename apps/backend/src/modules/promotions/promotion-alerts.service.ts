import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { RequestContextService } from '../../common/request-context/request-context.service';
import { hideStaffNames } from '../admin-platform/staff/staff-name-policy';
import { DataSource, EntityManager } from 'typeorm';

export type PromotionAlertKind = 'SHARED_DEVICE' | 'CODE_GUESSING' | 'BUDGET_BURN' | 'USE_THEN_CANCEL';

export interface PromotionAlertInput {
  kind: PromotionAlertKind;
  /** What the alert is about (one OPEN alert per kind + subject; repeats raise its count). No personal data in it. */
  subjectKey: string;
  customerId?: string | null;
  promotionId?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Promotion fraud alerts (owner decision 2026-12-04, "important to have"). Raising never breaks the business action it watches: inside a
 * transaction it runs in a savepoint and a failure is only logged. Staff review the alerts on Admin › Offers › Promo alerts.
 */
@Injectable()
export class PromotionAlertsService {
  private readonly logger = new Logger(PromotionAlertsService.name);

  constructor(
    private readonly ds: DataSource,
    @Optional() private readonly requestContext?: RequestContextService,
  ) {}

  async raise(manager: EntityManager | null, a: PromotionAlertInput): Promise<void> {
    const run = (m: EntityManager) =>
      m.query(
        `INSERT INTO promotion_alerts (kind, subject_key, customer_id, promotion_id, details) VALUES ($1, $2, $3, $4, $5::jsonb)
         ON CONFLICT (kind, subject_key) WHERE status = 'OPEN'
         DO UPDATE SET occurrences = promotion_alerts.occurrences + 1, last_seen_at = now(), details = EXCLUDED.details,
                       customer_id = coalesce(EXCLUDED.customer_id, promotion_alerts.customer_id)`,
        [a.kind, a.subjectKey.slice(0, 200), a.customerId ?? null, a.promotionId ?? null, JSON.stringify(a.details ?? {})],
      );
    try {
      if (manager?.queryRunner?.isTransactionActive) await manager.transaction((sp) => run(sp));
      else await run(manager ?? this.ds.manager);
    } catch (e) {
      this.logger.warn(`promotion alert ${a.kind} not recorded: ${(e as Error).message}`);
    }
  }

  async list(status: string | undefined) {
    const s = ['OPEN', 'DISMISSED', 'ACTIONED'].includes(String(status)) ? status : 'OPEN';
    const r = await this.ds.query(
      `SELECT a.*, u.full_name AS customer_name, p.name AS promotion_name, p.kind AS promotion_kind, r.full_name AS resolved_by_name
         FROM promotion_alerts a LEFT JOIN users u ON u.id = a.customer_id LEFT JOIN promotions p ON p.id = a.promotion_id
         LEFT JOIN users r ON r.id = a.resolved_by_user_id
        WHERE a.status = $1 ORDER BY a.last_seen_at DESC LIMIT 300`,
      [s],
    );
    await hideStaffNames((sql: string, params?: unknown[]) => this.ds.query(sql, params), this.requestContext, r, [['resolved_by_user_id', 'resolved_by_name']]);
    return r.map((x: any) => ({
      id: x.id, kind: x.kind, customerId: x.customer_id, customerName: x.customer_name, promotionId: x.promotion_id, promotionName: x.promotion_name, promotionKind: x.promotion_kind ?? null,
      details: x.details ?? {}, occurrences: x.occurrences, firstSeenAt: x.first_seen_at, lastSeenAt: x.last_seen_at, status: x.status,
      resolvedByName: x.resolved_by_name, resolvedAt: x.resolved_at, note: x.note,
    }));
  }

  async openCount(): Promise<number> {
    const [r] = await this.ds.query(`SELECT count(*)::int AS n FROM promotion_alerts WHERE status = 'OPEN'`);
    return Number(r?.n ?? 0);
  }

  async resolve(id: string, status: string, note: string | undefined, actorId: string) {
    if (!['DISMISSED', 'ACTIONED'].includes(status)) throw new BadRequestException({ message: 'status must be DISMISSED or ACTIONED.', details: { code: 'VALIDATION_FAILED' } });
    const [r] = await this.ds.query(
      `UPDATE promotion_alerts SET status = $2, note = $3, resolved_by_user_id = $4, resolved_at = now() WHERE id = $1 AND status = 'OPEN' RETURNING id`,
      [id, status, (note ?? '').trim().slice(0, 500) || null, actorId],
    );
    if (!r) throw new NotFoundException('Open alert not found.');
    return { id, status };
  }
}
