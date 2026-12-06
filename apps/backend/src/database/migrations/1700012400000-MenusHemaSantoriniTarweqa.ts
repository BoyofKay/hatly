import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  BranchMenu, HEMA_CREPE, MenuGroup, MenuItem, ProductSnapshot, SANTORINI_CAFE, TARWEQA, TARWEQA_BEFORE, TARWEQA_CATEGORIES_BEFORE,
} from './data/menus-2026-12-06';

/**
 * Owner request 2026-12-06 (Production menus, data only; no schema change). Built the same way as the other restaurants:
 * English + Arabic names, a required single-choice "Size | الحجم" (or "Cheese Option", "Flavor", "Type") group whose first choice is
 * the item's price and the others carry the difference, optional "Extras | إضافات" and "Removable Ingredients | مكونات يمكن إزالتها"
 * groups (free "Without X"), categories and items in the printed menu's order.
 *  1. Hema Crepe and Santorini Cafe: their (empty) branches get the full menu. Skipped when the branch is missing or already has
 *     categories or items, so a menu an admin started by hand is never mixed with this one.
 *  2. Tarweqa: new printed menu. Prices and sizes updated (crepes gain Small, burgers Triple), a "Mixed Pizza" category, new items,
 *     new descriptions and matching removable ingredients; items no longer on the menu are removed (soft delete, kept for order
 *     history); the Tarweqa Beef/Chicken burgers are renamed Super Beef/Chicken as printed. Matched by Production ids (QA is a copy).
 * Choices that disappear are soft-deleted (past orders keep their own copy) and dropped from open carts, as the admin panel does. Rollback: `down()` removes the two new menus and
 * puts every touched Tarweqa item, group and choice back as it was (snapshot in the data file).
 */
export class MenusHemaSantoriniTarweqa1700012400000 implements MigrationInterface {
  name = 'MenusHemaSantoriniTarweqa1700012400000';

  public async up(q: QueryRunner): Promise<void> {
    for (const menu of [HEMA_CREPE, SANTORINI_CAFE]) await createMenu(q, menu);
    await updateTarweqa(q, TARWEQA);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const menu of [HEMA_CREPE, SANTORINI_CAFE]) await removeCreatedMenu(q, menu);
    await restoreTarweqa(q);
  }
}

async function branchExists(q: QueryRunner, branchId: string): Promise<boolean> {
  const rows = await q.query(`SELECT 1 FROM vendor_branches WHERE id = $1 AND deleted_at IS NULL`, [branchId]);
  return rows.length > 0;
}

async function createMenu(q: QueryRunner, menu: BranchMenu): Promise<void> {
  if (!(await branchExists(q, menu.branch))) return;
  const [{ n }] = await q.query(
    `SELECT (SELECT count(*) FROM products WHERE vendor_branch_id = $1 AND deleted_at IS NULL)
          + (SELECT count(*) FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL) AS n`,
    [menu.branch],
  );
  if (Number(n) > 0) return;
  let catOrder = 1;
  for (const cat of menu.categories) {
    const categoryId = await insertCategory(q, menu.branch, cat.en, cat.ar, catOrder++);
    let order = 1;
    for (const item of cat.items) await insertItem(q, menu.branch, categoryId, item, order++);
  }
}

async function insertCategory(q: QueryRunner, branchId: string, en: string, ar: string, sortOrder: number): Promise<string> {
  const [row] = await q.query(
    `INSERT INTO product_categories (vendor_branch_id, name, name_ar, sort_order, is_active) VALUES ($1, $2, $3, $4, true) RETURNING id`,
    [branchId, en, ar, sortOrder],
  );
  return row.id;
}

async function insertItem(q: QueryRunner, branchId: string, categoryId: string, item: MenuItem, sortOrder: number): Promise<string> {
  const [row] = await q.query(
    `INSERT INTO products (vendor_branch_id, category_id, name, name_ar, description, description_ar, price_minor, pricing_unit, sort_order,
                           is_available, approval_status, inventory_mode)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'PIECE', $8, true, 'APPROVED', 'OPEN') RETURNING id`,
    [branchId, categoryId, item.en, item.ar, item.descEn ?? null, item.descAr ?? null, item.priceMinor, sortOrder],
  );
  let groupOrder = 0;
  for (const g of item.groups) await insertGroup(q, row.id, g, groupOrder++);
  return row.id;
}

async function insertGroup(q: QueryRunner, productId: string, g: MenuGroup, sortOrder: number): Promise<void> {
  const [row] = await q.query(
    `INSERT INTO product_options (product_id, name, name_ar, is_required, allows_multiple, min_selections, max_selections, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [productId, g.en, g.ar, g.required, g.multi, g.min, g.max, sortOrder],
  );
  let order = 0;
  for (const [en, ar, delta] of g.values) {
    await q.query(
      `INSERT INTO product_option_values (option_id, name, name_ar, price_delta_minor, sort_order) VALUES ($1, $2, $3, $4, $5)`,
      [row.id, en, ar, delta, order++],
    );
  }
}

async function updateTarweqa(q: QueryRunner, menu: BranchMenu): Promise<void> {
  if (!(await branchExists(q, menu.branch))) return;
  const live = new Set<string>(
    (await q.query(`SELECT id FROM products WHERE vendor_branch_id = $1 AND deleted_at IS NULL`, [menu.branch])).map((r: { id: string }) => r.id),
  );
  // Already applied (a new item of this migration exists): do nothing, so a re-run changes nothing.
  const newNames = menu.categories.flatMap((c) => c.items.filter((i) => !i.id).map((i) => i.en as string));
  const [{ n }] = await q.query(
    `SELECT count(*) AS n FROM products WHERE vendor_branch_id = $1 AND deleted_at IS NULL AND name = ANY($2::varchar[])`,
    [menu.branch, newNames],
  );
  if (Number(n) > 0) return;

  let catOrder = 1;
  for (const cat of menu.categories) {
    let categoryId = cat.id;
    if (categoryId) {
      await q.query(`UPDATE product_categories SET sort_order = $2, updated_at = now() WHERE id = $1`, [categoryId, catOrder++]);
    } else {
      categoryId = await insertCategory(q, menu.branch, cat.en, cat.ar, catOrder++);
    }
    let order = 1;
    for (const item of cat.items) {
      if (!item.id) {
        await insertItem(q, menu.branch, categoryId, item, order++);
        continue;
      }
      if (!live.has(item.id)) { order++; continue; }
      await q.query(
        `UPDATE products SET category_id = $2, sort_order = $3, price_minor = $4,
                name = coalesce($5, name), name_ar = coalesce($6, name_ar),
                description = coalesce($7, description), description_ar = coalesce($8, description_ar), updated_at = now()
          WHERE id = $1`,
        [item.id, categoryId, order++, item.priceMinor, item.en ?? null, item.ar ?? null, item.descEn ?? null, item.descAr ?? null],
      );
      for (const g of item.groups) await syncGroup(q, item.id, g);
      for (const name of item.dropGroups ?? []) {
        await detachFromCarts(q, `SELECT v.id FROM product_option_values v JOIN product_options o ON o.id = v.option_id
                                    WHERE o.product_id = $1 AND o.deleted_at IS NULL AND lower(o.name) = lower($2)`, [item.id, name]);
        await q.query(
          `UPDATE product_options SET deleted_at = now() WHERE product_id = $1 AND deleted_at IS NULL AND lower(name) = lower($2)`,
          [item.id, name],
        );
      }
    }
  }
  if (menu.remove?.length) {
    await q.query(`UPDATE products SET deleted_at = now() WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [menu.remove]);
  }
}

/** Make an existing item's group match `g`: same flags, choices updated by English name, new ones added, missing ones soft-deleted. */
async function syncGroup(q: QueryRunner, productId: string, g: MenuGroup): Promise<void> {
  const [existing] = await q.query(
    `SELECT id FROM product_options WHERE product_id = $1 AND deleted_at IS NULL AND lower(name) = lower($2) ORDER BY sort_order LIMIT 1`,
    [productId, g.en],
  );
  if (!existing) {
    const [{ next }] = await q.query(
      `SELECT coalesce(max(sort_order) + 1, 0) AS next FROM product_options WHERE product_id = $1 AND deleted_at IS NULL`,
      [productId],
    );
    await insertGroup(q, productId, g, Number(next));
    return;
  }
  await q.query(
    `UPDATE product_options SET name_ar = $2, is_required = $3, allows_multiple = $4, min_selections = $5, max_selections = $6, updated_at = now()
      WHERE id = $1`,
    [existing.id, g.ar, g.required, g.multi, g.min, g.max],
  );
  const values: Array<{ id: string; name: string }> = await q.query(
    `SELECT id, name FROM product_option_values WHERE option_id = $1 AND deleted_at IS NULL`,
    [existing.id],
  );
  const kept = new Set<string>();
  let order = 0;
  for (const [en, ar, delta] of g.values) {
    const match = values.find((v) => v.name.toLowerCase() === en.toLowerCase() && !kept.has(v.id));
    if (match) {
      kept.add(match.id);
      await q.query(
        `UPDATE product_option_values SET name = $2, name_ar = $3, price_delta_minor = $4, sort_order = $5, updated_at = now() WHERE id = $1`,
        [match.id, en, ar, delta, order++],
      );
    } else {
      await q.query(
        `INSERT INTO product_option_values (option_id, name, name_ar, price_delta_minor, sort_order) VALUES ($1, $2, $3, $4, $5)`,
        [existing.id, en, ar, delta, order++],
      );
    }
  }
  const gone = values.filter((v) => !kept.has(v.id)).map((v) => v.id);
  if (gone.length) {
    await detachFromCarts(q, `SELECT unnest($1::uuid[])`, [gone]);
    await q.query(`UPDATE product_option_values SET deleted_at = now() WHERE id = ANY($1::uuid[])`, [gone]);
  }
}

/**
 * A cart line keeps the ids of its chosen choices; a soft-deleted choice would load as nothing and break the cart, so (exactly as
 * deleting a choice in the admin panel does) carts drop the choices that go away. The cart line itself stays.
 */
async function detachFromCarts(q: QueryRunner, valueIdsSql: string, params: unknown[]): Promise<void> {
  await q.query(`DELETE FROM cart_item_option_values WHERE product_option_value_id IN (${valueIdsSql})`, params);
}

async function removeCreatedMenu(q: QueryRunner, menu: BranchMenu): Promise<void> {
  const names = menu.categories.flatMap((c) => c.items.map((i) => i.en as string));
  const catNames = menu.categories.map((c) => c.en);
  await q.query(
    `UPDATE products SET deleted_at = now() WHERE vendor_branch_id = $1 AND deleted_at IS NULL AND name = ANY($2::varchar[])`,
    [menu.branch, names],
  );
  await q.query(
    `UPDATE product_categories c SET deleted_at = now()
      WHERE c.vendor_branch_id = $1 AND c.deleted_at IS NULL AND c.name = ANY($2::varchar[])
        AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL)`,
    [menu.branch, catNames],
  );
}

async function restoreTarweqa(q: QueryRunner): Promise<void> {
  const menu = TARWEQA;
  const newNames = menu.categories.flatMap((c) => c.items.filter((i) => !i.id).map((i) => i.en as string));
  await q.query(
    `UPDATE products SET deleted_at = now() WHERE vendor_branch_id = $1 AND deleted_at IS NULL AND name = ANY($2::varchar[])`,
    [menu.branch, newNames],
  );
  for (const p of TARWEQA_BEFORE) await restoreProduct(q, p);
  for (const c of TARWEQA_CATEGORIES_BEFORE) {
    await q.query(`UPDATE product_categories SET sort_order = $2, updated_at = now() WHERE id = $1`, [c.id, c.sortOrder]);
  }
  const newCats = menu.categories.filter((c) => !c.id).map((c) => c.en);
  await q.query(
    `UPDATE product_categories c SET deleted_at = now()
      WHERE c.vendor_branch_id = $1 AND c.deleted_at IS NULL AND c.name = ANY($2::varchar[])
        AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL)`,
    [menu.branch, newCats],
  );
}

async function restoreProduct(q: QueryRunner, p: ProductSnapshot): Promise<void> {
  await q.query(
    `UPDATE products SET deleted_at = NULL, category_id = $2, sort_order = $3, name = $4, name_ar = $5, description = $6,
            description_ar = $7, price_minor = $8, updated_at = now()
      WHERE id = $1`,
    [p.id, p.categoryId, p.sortOrder, p.name, p.nameAr, p.descEn, p.descAr, p.priceMinor],
  );
  const groupIds = p.groups.map((g) => g.id);
  // Groups this migration added to the item go away; the original ones come back with their choices.
  const addedGroups = `SELECT id FROM product_options WHERE product_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`;
  await detachFromCarts(q, `SELECT v.id FROM product_option_values v WHERE v.option_id IN (${addedGroups})`, [p.id, groupIds]);
  await q.query(
    `UPDATE product_options SET deleted_at = now() WHERE product_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`,
    [p.id, groupIds],
  );
  for (const g of p.groups) {
    await q.query(
      `UPDATE product_options SET deleted_at = NULL, sort_order = $2, name_ar = $3, is_required = $4, allows_multiple = $5,
              min_selections = $6, max_selections = $7 WHERE id = $1`,
      [g.id, g.sortOrder, g.nameAr, g.required, g.multi, g.min, g.max],
    );
    const valueIds = g.values.map((v) => v.id);
    await detachFromCarts(q, `SELECT id FROM product_option_values WHERE option_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`, [g.id, valueIds]);
    await q.query(
      `UPDATE product_option_values SET deleted_at = now() WHERE option_id = $1 AND deleted_at IS NULL AND NOT (id = ANY($2::uuid[]))`,
      [g.id, valueIds],
    );
    for (const v of g.values) {
      await q.query(
        `UPDATE product_option_values SET deleted_at = NULL, name = $2, name_ar = $3, price_delta_minor = $4, sort_order = $5 WHERE id = $1`,
        [v.id, v.name, v.nameAr, v.delta, v.sortOrder],
      );
    }
  }
}
