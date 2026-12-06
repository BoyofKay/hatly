import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner request 2026-12-06: an item's option values ("S / M / L", "Extras"…) get an admin-set display order.
 *  - `product_option_values.sort_order`, new values go last (the order they are entered); admins can reorder in the panel.
 *  - One-time arrangement of every existing menu: cheapest first; values of the same price follow the order they are named in the
 *    item's description (Arabic description first, then English); values the description does not name take the order the same
 *    value name has on the store's other items (so a store's "Extras" read the same on every item), then name, then age.
 * Display only: prices, rules, carts and orders are untouched. Rollback: `down()` drops the column (lists fall back to oldest first).
 */
export class OptionValueOrder1700012000000 implements MigrationInterface {
  name = 'OptionValueOrder1700012000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "product_option_values" ADD COLUMN IF NOT EXISTS "sort_order" int NOT NULL DEFAULT 0`);
    await q.query(`
      WITH base AS (
        SELECT v.id, v.option_id, p.vendor_branch_id AS branch, v.price_delta_minor AS price, v.created_at,
               lower(btrim(split_part(v.name, ' (', 1))) AS name_key,
               CASE
                 WHEN coalesce(btrim(v.name_ar), '') <> '' AND strpos(coalesce(p.description_ar, ''), btrim(v.name_ar)) > 0
                   THEN strpos(p.description_ar, btrim(v.name_ar))
                 WHEN btrim(split_part(v.name, ' (', 1)) <> '' AND strpos(lower(coalesce(p.description, '')), lower(btrim(split_part(v.name, ' (', 1)))) > 0
                   THEN 100000 + strpos(lower(p.description), lower(btrim(split_part(v.name, ' (', 1))))
               END AS pos
          FROM product_option_values v
          JOIN product_options o ON o.id = v.option_id
          JOIN products p ON p.id = o.product_id
      ),
      ranked AS (
        SELECT b.*, CASE WHEN b.pos IS NOT NULL THEN rank() OVER (PARTITION BY b.option_id, b.pos IS NULL ORDER BY b.pos) END AS own_rank
          FROM base b
      ),
      unified AS (
        SELECT r.*, min(r.own_rank) OVER (PARTITION BY r.branch, r.name_key) AS store_rank FROM ranked r
      )
      UPDATE product_option_values v SET sort_order = x.n
        FROM (
          SELECT id, (row_number() OVER (
            PARTITION BY option_id
            ORDER BY price, coalesce(own_rank, store_rank) NULLS LAST, store_rank NULLS LAST, name_key, created_at, id) - 1)::int AS n
          FROM unified
        ) x
       WHERE x.id = v.id`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "product_option_values" DROP COLUMN IF EXISTS "sort_order"`);
  }
}
