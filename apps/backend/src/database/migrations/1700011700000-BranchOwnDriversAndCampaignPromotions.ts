import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-022 (owner decisions 2026-12-05):
 *  - B: a branch may say it has its own delivery drivers. Default false (every current store uses Hatly drivers). Recorded only; the
 *    business process for such stores (and store delivery-fee offers) comes later.
 *  - E: a campaign can also switch codes and deals (promotions) on and off: the item type PROMOTION is added to campaign items.
 * Additive; rolling back drops the column and removes PROMOTION items.
 */
export class BranchOwnDriversAndCampaignPromotions1700011700000 implements MigrationInterface {
  name = 'BranchOwnDriversAndCampaignPromotions1700011700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "vendor_branches" ADD COLUMN IF NOT EXISTS "has_own_drivers" boolean NOT NULL DEFAULT false`);
    await this.replaceItemTypeCheck(q, `'OFFER','BANNER','BROADCAST','PROMOTION'`);
  }

  /** The item-type CHECK was created unnamed; find it by its column and replace it with a named one. */
  private async replaceItemTypeCheck(q: QueryRunner, allowed: string): Promise<void> {
    const rows: Array<{ conname: string }> = await q.query(
      `SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'campaign_items' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%item_type%'`,
    );
    for (const r of rows) await q.query(`ALTER TABLE "campaign_items" DROP CONSTRAINT "${r.conname}"`);
    await q.query(`ALTER TABLE "campaign_items" ADD CONSTRAINT "CHK_campaign_items_type" CHECK ("item_type" IN (${allowed}))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Promotions a running campaign switched on would never be switched off once its items are gone: switch them off first.
    await q.query(
      `UPDATE "promotions" SET "is_active" = false, "updated_at" = now()
        WHERE "id" IN (SELECT ci."item_id" FROM "campaign_items" ci JOIN "campaigns" c ON c."id" = ci."campaign_id"
                        WHERE ci."item_type" = 'PROMOTION' AND ci."started_by_campaign" AND c."status" = 'RUNNING')`,
    );
    await q.query(`DELETE FROM "campaign_items" WHERE "item_type" = 'PROMOTION'`);
    await this.replaceItemTypeCheck(q, `'OFFER','BANNER','BROADCAST'`);
    await q.query(`ALTER TABLE "vendor_branches" DROP COLUMN IF EXISTS "has_own_drivers"`);
  }
}
