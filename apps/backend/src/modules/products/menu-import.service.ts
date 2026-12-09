import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import * as XLSX from 'xlsx';
import { UploadsService } from '../uploads/uploads.service';
import { Product } from './entities/product.entity';
import { InventoryMode } from './inventory-mode.enum';
import { PricingUnit } from './pricing-unit.enum';
import { ProductOptionsService } from './product-options.service';
import { ProductsService } from './products.service';
import { MAX_OPTION_GROUPS_PER_PRODUCT, MAX_VALUES_PER_OPTION_GROUP } from './dto/product-option.dto';

/**
 * Full menu import for a store branch (owner report 2026-11-21: "I tried to upload a restaurant's menu using the downloaded template and it
 * failed"). The old template (ProductExcelImportService, kept for vendors) can only UPDATE products that already exist — every row needs a
 * productId — so a new restaurant's menu could never be uploaded with it.
 *
 * This import does what onboarding needs, in ONE upload:
 *  - "Menu" sheet: one row per product. productId empty → a NEW product; productId filled → that product is updated. Categories are
 *    matched by name and created when new. Price, unit (piece / kg), stock, availability, Arabic names and descriptions.
 *  - "Options" sheet (optional): option groups and their choices (sizes, add-ons, …), one row per choice, with an extra price.
 *  - Photos (optional): upload a .zip that holds the .xlsx AND the photos; the "image" column names the photo file. Each photo is checked
 *    (real JPEG/PNG/WebP, ≤ 5 MB) and stored exactly like a photo uploaded on the product page.
 *
 * Safety: Validate never writes anything. Apply re-reads and re-checks the same file and runs everything in ONE database transaction —
 * any error and nothing is saved. Re-uploading the same file does not duplicate products (a new row whose name already exists in the
 * branch is refused: use the downloaded template, which carries each product's id).
 */

export const MENU_IMPORT_MAX_UPLOAD_BYTES = 60 * 1024 * 1024;
const MAX_MENU_ROWS = 500;
const MAX_OPTION_ROWS = 3000;
const MAX_PHOTOS = 400;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

export interface Col { key: string; en: string; ar: string; width: number }
export const MENU_COLS: Col[] = [
  { key: 'productId', en: 'leave empty for a new product', ar: 'اتركه فارغًا للمنتج الجديد', width: 38 },
  { key: 'category', en: 'category', ar: 'القسم', width: 20 },
  { key: 'categoryAr', en: 'category (Arabic)', ar: 'القسم بالعربي', width: 20 },
  { key: 'categoryOrder', en: 'category position 1, 2, 3…', ar: 'ترتيب القسم', width: 10 },
  { key: 'order', en: 'position in its category 1, 2, 3…', ar: 'الترتيب داخل القسم', width: 10 },
  { key: 'name', en: 'product name', ar: 'اسم المنتج', width: 26 },
  { key: 'nameAr', en: 'name (Arabic)', ar: 'الاسم بالعربي', width: 26 },
  { key: 'description', en: 'description', ar: 'الوصف', width: 30 },
  { key: 'descriptionAr', en: 'description (Arabic)', ar: 'الوصف بالعربي', width: 30 },
  { key: 'price', en: 'price EGP', ar: 'السعر بالجنيه', width: 12 },
  { key: 'unit', en: 'PIECE or WEIGHT', ar: 'قطعة أو وزن', width: 12 },
  { key: 'stock', en: 'OPEN or TRACKED', ar: 'مفتوح أو محدود', width: 12 },
  { key: 'quantity', en: 'pieces, or kg for WEIGHT', ar: 'الكمية (قطع أو كجم)', width: 12 },
  { key: 'available', en: 'TRUE / FALSE', ar: 'متاح', width: 10 },
  { key: 'image', en: 'photo file name', ar: 'اسم ملف الصورة', width: 22 },
];
const OPTION_COLS: Col[] = [
  { key: 'product', en: 'product name or id', ar: 'اسم المنتج أو رقمه', width: 26 },
  { key: 'group', en: 'option group', ar: 'مجموعة الاختيارات', width: 20 },
  { key: 'groupAr', en: 'group (Arabic)', ar: 'المجموعة بالعربي', width: 20 },
  { key: 'required', en: 'TRUE / FALSE', ar: 'إجباري', width: 10 },
  { key: 'multiple', en: 'TRUE / FALSE', ar: 'اختيار متعدد', width: 10 },
  { key: 'min', en: 'min choices', ar: 'أقل عدد', width: 8 },
  { key: 'max', en: 'max choices', ar: 'أكبر عدد', width: 8 },
  { key: 'choice', en: 'choice', ar: 'الاختيار', width: 20 },
  { key: 'choiceAr', en: 'choice (Arabic)', ar: 'الاختيار بالعربي', width: 20 },
  { key: 'extraPrice', en: 'extra EGP (+/-)', ar: 'سعر إضافي', width: 12 },
];

export interface MenuImportRowReport {
  sheet: 'Menu' | 'Options' | 'Photos';
  rowNumber: number | null;
  label: string | null;
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'OPTIONS' | 'SKIP';
  errors: string[];
}

export interface MenuImportSummary {
  status: 'READY' | 'FAILED' | 'APPLIED';
  counts: { newProducts: number; updatedProducts: number; unchangedProducts: number; newCategories: number; optionGroups: number; photos: number };
  rows: MenuImportRowReport[];
}

interface MenuRow {
  rowNumber: number;
  productId: string | null;
  category: string | null;
  categoryAr: string | null;
  /** Owner request 2026-12-01: menu order from the sheet (blank = keep the current position). */
  categoryOrder: number | null;
  order: number | null;
  name: string | null;
  nameAr: string | null;
  description: string | null;
  descriptionAr: string | null;
  priceMinor: number | null;
  unit: PricingUnit | null;
  stock: InventoryMode | null;
  quantity: number | null;
  /** The stock cell as typed (pieces, or kg for WEIGHT) — converted once the unit is known. */
  quantityRaw: any;
  available: boolean | null;
  image: string | null;
  report: MenuImportRowReport;
}

interface OptionGroupPlan {
  productRef: string;
  rowNumber: number;
  name: string;
  nameAr: string | null;
  isRequired: boolean;
  allowsMultiple: boolean;
  minSelections?: number;
  maxSelections?: number;
  values: Array<{ name: string; nameAr: string | null; priceDeltaMinor: number }>;
  report: MenuImportRowReport;
}

interface ExistingGroup {
  productId: string;
  productName: string;
  name: string;
  nameAr: string | null;
  isRequired: boolean;
  allowsMultiple: boolean;
  minSelections: number;
  maxSelections: number | null;
  values: Array<{ name: string; nameAr: string | null; priceDeltaMinor: number }>;
}

/**
 * Is an Options-sheet group the same as a group the product already has? Limits are compared after the same normalising the server
 * applies when it saves a group (single choice has no maximum; required means at least 1), choices by name (any order).
 */
export function sameOptionGroup(
  sheet: Pick<OptionGroupPlan, 'name' | 'nameAr' | 'isRequired' | 'allowsMultiple' | 'minSelections' | 'maxSelections' | 'values'>,
  current: Omit<ExistingGroup, 'productId' | 'productName'>,
): boolean {
  const norm = (isRequired: boolean, allowsMultiple: boolean, min: number, max: number | null) => {
    if (!allowsMultiple) max = null;
    if (isRequired && min < 1) min = 1;
    if (min >= 1) isRequired = true;
    return `${isRequired}|${allowsMultiple}|${min}|${max}`;
  };
  const text = (x: string | null | undefined) => (x ?? '').trim();
  if (text(sheet.name).toLocaleLowerCase() !== text(current.name).toLocaleLowerCase() || text(sheet.nameAr) !== text(current.nameAr)) return false;
  if (norm(sheet.isRequired, sheet.allowsMultiple, sheet.minSelections ?? 0, sheet.maxSelections ?? null) !== norm(current.isRequired, current.allowsMultiple, current.minSelections, current.maxSelections)) return false;
  if (sheet.values.length !== current.values.length) return false;
  const byName = new Map(current.values.map((v) => [text(v.name).toLocaleLowerCase(), v]));
  return sheet.values.every((v) => {
    const c = byName.get(text(v.name).toLocaleLowerCase());
    return !!c && text(c.nameAr) === text(v.nameAr) && c.priceDeltaMinor === v.priceDeltaMinor;
  });
}

const ROLLBACK = Symbol('menu-import-rollback');
/** The branch's menu in the order customers see it (same order as the admin page): categories, then products inside each one.
 *  Shared by the full menu template and the store's stock/price sheet so both list the same rows in the same order. */
export async function menuRowsInOrder(ds: { query: (sql: string, params?: unknown[]) => Promise<any> }, branchId: string): Promise<Array<Record<string, any>>> {
  return ds.query(
    `SELECT p.id, p.name, p.name_ar, p.description, p.description_ar, p.price_minor, p.pricing_unit, p.inventory_mode, p.quantity, p.is_available,
            c.name AS category, c.name_ar AS category_ar,
            cr.pos AS cat_pos,
            row_number() OVER (PARTITION BY c.id ORDER BY p.sort_order, p.created_at DESC, p.id) AS pos
       FROM products p JOIN product_categories c ON c.id = p.category_id
       -- positions count EVERY category of the branch (empty ones too), exactly as the import and the admin page do
       JOIN (SELECT id, row_number() OVER (ORDER BY sort_order, created_at DESC, id) AS pos
               FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL) cr ON cr.id = c.id
      WHERE p.vendor_branch_id = $1 AND p.deleted_at IS NULL
      ORDER BY cat_pos, pos`,
    [branchId],
  );
}

/** One menu row (from menuRowsInOrder) as template cell values keyed by MENU_COLS key. */
export function menuRowValues(p: Record<string, any>): Record<string, unknown> {
  return {
    productId: p.id, category: p.category, categoryAr: p.category_ar, categoryOrder: Number(p.cat_pos), order: Number(p.pos),
    name: p.name, nameAr: p.name_ar, description: p.description, descriptionAr: p.description_ar, price: Number(p.price_minor) / 100,
    unit: p.pricing_unit, stock: p.inventory_mode, quantity: p.quantity === null ? '' : p.pricing_unit === 'WEIGHT' ? Number(p.quantity) / 1000 : p.quantity,
    available: p.is_available ? 'TRUE' : 'FALSE',
  };
}

const lc = (s: string) => s.trim().toLocaleLowerCase();

@Injectable()
export class MenuImportService {
  constructor(
    private readonly ds: DataSource,
    private readonly products: ProductsService,
    private readonly options: ProductOptionsService,
    private readonly uploads: UploadsService,
  ) {}

  // ================================================================== template

  async template(branchId: string): Promise<Buffer> {
    await this.requireBranch(branchId);
    // The menu in the order customers see it (same order as the admin page): categories, then products inside each one.
    const rows = await menuRowsInOrder(this.ds, branchId);
    const row = (v: Record<string, unknown>) => MENU_COLS.map((c) => v[c.key] ?? '');
    const menu: any[][] = [MENU_COLS.map((c) => `${c.key} | ${c.ar}`), MENU_COLS.map((c) => c.en)];
    for (const p of rows) menu.push(row(menuRowValues(p)));
    if (rows.length === 0) {
      // A new store: two example rows the admin overwrites (they are real rows — delete them if not wanted).
      menu.push(row({ category: 'Burgers', categoryAr: 'برجر', categoryOrder: 1, order: 1, name: 'Classic Burger', nameAr: 'برجر كلاسيك', description: 'Beef patty, cheese, lettuce', descriptionAr: 'لحم بقري وجبنة وخس', price: 95, unit: 'PIECE', stock: 'OPEN', available: 'TRUE', image: 'classic-burger.jpg' }));
      menu.push(row({ category: 'Grills', categoryAr: 'مشويات', categoryOrder: 2, order: 1, name: 'Kofta (per kg)', nameAr: 'كفتة (بالكيلو)', price: 420, unit: 'WEIGHT', stock: 'OPEN', available: 'TRUE' }));
    }
    const options: any[][] = [OPTION_COLS.map((c) => `${c.key} | ${c.ar}`), OPTION_COLS.map((c) => c.en)];
    // Owner request 2026-12-01: the options already on the menu are in the sheet too (re-uploading them unchanged changes nothing).
    for (const g of await this.existingOptions(branchId)) {
      g.values.forEach((v, i) => options.push([
        g.productName, g.name, g.nameAr ?? '',
        i === 0 ? (g.isRequired ? 'TRUE' : 'FALSE') : '', i === 0 ? (g.allowsMultiple ? 'TRUE' : 'FALSE') : '',
        i === 0 ? g.minSelections : '', i === 0 && g.maxSelections !== null ? g.maxSelections : '',
        v.name, v.nameAr ?? '', v.priceDeltaMinor / 100,
      ]));
    }
    if (rows.length === 0) {
      options.push(['Classic Burger', 'Size', 'الحجم', 'TRUE', 'FALSE', '', '', 'Single', 'سنجل', 0]);
      options.push(['Classic Burger', 'Size', 'الحجم', '', '', '', '', 'Double', 'دبل', 40]);
      options.push(['Classic Burger', 'Extras', 'إضافات', 'FALSE', 'TRUE', 0, 3, 'Extra cheese', 'جبنة زيادة', 15]);
      options.push(['Classic Burger', 'Extras', 'إضافات', '', '', '', '', 'Bacon', 'بيكون', 25]);
    }
    const wb = XLSX.utils.book_new();
    const instructions = XLSX.utils.aoa_to_sheet(INSTRUCTIONS.map((line) => [line]));
    instructions['!cols'] = [{ wch: 120 }];
    XLSX.utils.book_append_sheet(wb, instructions, 'Instructions');
    const menuSheet = XLSX.utils.aoa_to_sheet(menu);
    menuSheet['!cols'] = MENU_COLS.map((c) => ({ wch: c.width }));
    XLSX.utils.book_append_sheet(wb, menuSheet, 'Menu');
    const optionSheet = XLSX.utils.aoa_to_sheet(options);
    optionSheet['!cols'] = OPTION_COLS.map((c) => ({ wch: c.width }));
    XLSX.utils.book_append_sheet(wb, optionSheet, 'Options');
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  // ================================================================== validate / apply

  validate(branchId: string, upload: Buffer): Promise<MenuImportSummary> {
    return this.run(branchId, upload, null);
  }

  async apply(branchId: string, upload: Buffer, actor: { userId: string; role: string }): Promise<MenuImportSummary> {
    const checked = await this.run(branchId, upload, null);
    if (checked.status === 'FAILED') {
      throw new BadRequestException({ message: 'The file has errors. Nothing was saved.', details: { code: 'IMPORT_VALIDATION_FAILED', summary: checked } });
    }
    return this.run(branchId, upload, actor);
  }

  private async run(branchId: string, upload: Buffer, actor: { userId: string; role: string } | null): Promise<MenuImportSummary> {
    await this.requireBranch(branchId);
    const { workbook, photos } = this.unpack(upload);
    const menuRows = this.parseMenu(workbook);
    const groups = this.parseOptions(workbook);
    const counts = { newProducts: 0, updatedProducts: 0, unchangedProducts: 0, newCategories: 0, optionGroups: 0, photos: 0 };
    const extra: MenuImportRowReport[] = [];

    // ---- checks that need the database but write nothing
    const existing: Array<{ id: string; name: string; pricing_unit: string; inventory_mode: string; has_options: boolean }> = await this.ds.query(
      `SELECT p.id, p.name, p.pricing_unit, p.inventory_mode, EXISTS (SELECT 1 FROM product_options o WHERE o.product_id = p.id AND o.deleted_at IS NULL) AS has_options
         FROM products p WHERE p.vendor_branch_id = $1 AND p.deleted_at IS NULL`,
      [branchId],
    );
    const byId = new Map(existing.map((p) => [p.id, p]));
    // Stock: whole pieces, or KILOGRAMS (up to 3 decimals) for products sold by weight — stored as grams.
    for (const r of menuRows) {
      if (r.quantityRaw === null || r.quantityRaw === undefined) continue;
      const unit = r.unit ?? (r.productId ? byId.get(r.productId)?.pricing_unit : null) ?? PricingUnit.PIECE;
      const n = Number(String(r.quantityRaw).replace(',', '.'));
      if (unit === PricingUnit.WEIGHT) {
        if (!Number.isFinite(n) || n < 0 || Math.abs(Math.round(n * 1000) - n * 1000) > 1e-6) r.report.errors.push('quantity for a WEIGHT product is in kg, e.g. 12.5 (up to 3 decimals).');
        else r.quantity = Math.round(n * 1000);
      } else if (!Number.isInteger(n) || n < 0) r.report.errors.push('quantity must be a whole number of pieces, 0 or more.');
      else r.quantity = n;
    }
    const byName = new Map(existing.map((p) => [lc(p.name), p]));
    const newNames = new Map<string, number>();
    for (const r of menuRows) {
      if (r.productId) {
        const p = byId.get(r.productId);
        if (!p) r.report.errors.push('productId is not a product of this branch (it may have been deleted). Clear it to add the row as a new product.');
        else if (r.unit && r.unit !== p.pricing_unit) {
          // Owner decision 2026-12-02: the unit can change; its price (and stock, if counted) must be on the same row, in the new unit.
          if (r.priceMinor === null) r.report.errors.push('Changing PIECE / WEIGHT needs the new price on this row.');
          if ((r.stock ?? p.inventory_mode) === InventoryMode.TRACKED && r.quantity === null) r.report.errors.push('Changing PIECE / WEIGHT of a counted (TRACKED) product needs the new quantity on this row (pieces, or kg for WEIGHT).');
        }
      } else if (r.name) {
        if (byName.has(lc(r.name))) r.report.errors.push(`A product named "${r.name}" already exists in this branch. To change it, use the downloaded template (its row carries the productId).`);
        const seen = newNames.get(lc(r.name));
        if (seen) r.report.errors.push(`The same new product name is also on row ${seen}.`);
        else newNames.set(lc(r.name), r.rowNumber);
      }
      if (r.image) {
        if (!photos) r.report.errors.push('This row names a photo, but the upload is a plain .xlsx. Put the .xlsx and the photos in one .zip and upload the .zip.');
        else if (!photos.has(lc(r.image))) r.report.errors.push(`Photo "${r.image}" is not in the .zip.`);
      }
    }
    const seenIds = new Map<string, number>();
    for (const r of menuRows) {
      if (!r.productId) continue;
      const first = seenIds.get(r.productId);
      if (first) r.report.errors.push(`The same productId is also on row ${first}.`);
      else seenIds.set(r.productId, r.rowNumber);
    }
    // option groups → their product
    const menuByName = new Map(menuRows.filter((r) => r.name).map((r) => [lc(r.name!), r]));
    const groupsPerProduct = new Map<string, number>();
    // Owner request 2026-12-01: the downloaded sheet lists the options already saved. A group identical to a saved one is left
    // unchanged; a new group name is added; a saved group with different settings is refused (it is edited on the product page).
    const savedGroups = new Map<string, ExistingGroup[]>();
    for (const eg of await this.existingOptions(branchId)) savedGroups.set(eg.productId, [...(savedGroups.get(eg.productId) ?? []), eg]);
    for (const g of groups) {
      if (g.report.action === 'SKIP') continue;
      const target = byId.get(g.productRef) ?? byName.get(lc(g.productRef));
      const fromMenu = menuByName.get(lc(g.productRef)) ?? menuRows.find((r) => r.productId === g.productRef);
      if (!target && !fromMenu) g.report.errors.push(`Product "${g.productRef}" is not on the Menu sheet and not in this branch.`);
      const existingTarget = target ?? (fromMenu?.productId ? byId.get(fromMenu.productId) : undefined);
      const saved = existingTarget ? savedGroups.get(existingTarget.id) ?? [] : [];
      const sameName = saved.find((eg) => lc(eg.name) === lc(g.name));
      const key = existingTarget ? existingTarget.id : lc(g.productRef);
      if (!groupsPerProduct.has(key)) groupsPerProduct.set(key, saved.length);
      if (sameName) {
        if (sameOptionGroup(g, sameName)) g.report.action = 'UNCHANGED';
        else g.report.errors.push(`"${existingTarget!.name}" › "${g.name}" is different from the options already saved. Change saved options on the product page (Options → Edit); the import leaves matching groups unchanged and only adds new groups.`);
        continue;
      }
      groupsPerProduct.set(key, (groupsPerProduct.get(key) ?? 0) + 1);
      if (groupsPerProduct.get(key)! > MAX_OPTION_GROUPS_PER_PRODUCT) g.report.errors.push(`A product can have at most ${MAX_OPTION_GROUPS_PER_PRODUCT} option groups.`);
    }
    if (photos) {
      const used = new Set(menuRows.map((r) => (r.image ? lc(r.image) : '')).filter(Boolean));
      if (used.size > MAX_PHOTOS) extra.push({ sheet: 'Photos', rowNumber: null, label: null, action: 'SKIP', errors: [`At most ${MAX_PHOTOS} photos per upload.`] });
      for (const name of used) {
        const ph = photos.get(name);
        if (ph && ph.content.length > MAX_PHOTO_BYTES) extra.push({ sheet: 'Photos', rowNumber: null, label: ph.name, action: 'SKIP', errors: ['Photo is larger than 5 MB.'] });
      }
    }

    // one category = one position (the same categoryOrder on all its rows)
    const catOrder = new Map<string, { order: number; row: number }>();
    for (const r of menuRows) {
      if (!r.category || r.categoryOrder === null) continue;
      const seen = catOrder.get(lc(r.category));
      if (seen && seen.order !== r.categoryOrder) r.report.errors.push(`categoryOrder for "${r.category}" is ${seen.order} on row ${seen.row} — use the same number on every row of a category.`);
      else if (!seen) catOrder.set(lc(r.category), { order: r.categoryOrder, row: r.rowNumber });
    }

    // a NEW category needs its Arabic name on at least one of its rows
    const existingCats: Array<{ name: string }> = await this.ds.query(`SELECT name FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL`, [branchId]);
    const knownCats = new Set(existingCats.map((c) => lc(c.name)));
    const catAr = new Map<string, string>();
    for (const r of menuRows) if (r.category && r.categoryAr) catAr.set(lc(r.category), r.categoryAr);
    for (const r of menuRows) {
      if (r.category && !knownCats.has(lc(r.category)) && !catAr.has(lc(r.category))) {
        r.report.errors.push(`The new category "${r.category}" needs its Arabic name in categoryAr.`);
      } else if (r.category && !r.categoryAr && catAr.has(lc(r.category))) {
        r.categoryAr = catAr.get(lc(r.category))!;
      }
    }

    const allReports = () => [...menuRows.map((r) => r.report), ...groups.map((g) => g.report), ...extra];
    const failed = () => allReports().some((r) => r.errors.length > 0);
    if (failed()) return { status: 'FAILED', counts, rows: allReports() };

    // ---- photos are stored before the transaction (storage is not transactional); only on Apply
    const photoUrls = new Map<string, string>();
    if (actor && photos) {
      for (const r of menuRows) {
        if (!r.image || photoUrls.has(lc(r.image))) continue;
        const ph = photos.get(lc(r.image))!;
        try {
          const up = await this.uploads.upload(Buffer.from(ph.content).toString('base64'), ph.name, actor.userId);
          photoUrls.set(lc(r.image), up.url);
        } catch (err: any) {
          r.report.errors.push(`Photo "${r.image}": ${err?.response?.message ?? err?.message ?? 'not a valid image'}`);
        }
      }
      if (failed()) return { status: 'FAILED', counts, rows: allReports() };
    }

    // ---- the database work: one transaction; every row in its own savepoint so all errors are reported; rolled back unless applying
    try {
      await this.ds.transaction(async (m) => {
        const categoryIds = await this.ensureCategories(m, branchId, menuRows, actor !== null, counts);
        const createdIds = new Map<string, string>(); // lc(name) → new product id
        for (const r of menuRows) {
          await this.savepoint(m, r.report, async (sm) => {
            const categoryId = r.category ? categoryIds.get(lc(r.category)) : undefined;
            const imageUrl = r.image ? photoUrls.get(lc(r.image)) ?? `pending:${r.image}` : undefined;
            if (!r.productId) {
              const created = await this.products.adminCreateProduct(
                {
                  vendorBranchId: branchId,
                  categoryId: categoryId!,
                  name: r.name!,
                  ...(r.nameAr ? { nameAr: r.nameAr } : {}),
                  ...(r.description ? { description: r.description } : {}),
                  ...(r.descriptionAr ? { descriptionAr: r.descriptionAr } : {}),
                  ...(imageUrl && actor ? { imageUrl } : {}),
                  priceMinor: r.priceMinor!,
                  pricingUnit: r.unit ?? PricingUnit.PIECE,
                  inventoryMode: r.stock ?? InventoryMode.OPEN,
                  ...(r.quantity !== null ? { quantity: r.quantity } : {}),
                  isAvailable: r.available ?? true,
                },
                { manager: sm },
              );
              createdIds.set(lc(r.name!), created.id);
              r.report.action = 'CREATE';
              counts.newProducts += 1;
              if (r.image) counts.photos += 1;
              return;
            }
            const current = await sm.findOne(Product, { where: { id: r.productId } });
            const patch: Record<string, unknown> = {};
            const setIf = (key: keyof Product, value: unknown) => { if (value !== null && value !== undefined && value !== (current as any)[key]) patch[key] = value; };
            setIf('categoryId', categoryId);
            setIf('name', r.name);
            setIf('nameAr', r.nameAr);
            setIf('description', r.description);
            setIf('descriptionAr', r.descriptionAr);
            setIf('priceMinor', r.priceMinor);
            if (r.unit && r.unit !== current!.pricingUnit) {
              // the unit change carries its price and stock again (see the validation above)
              patch.pricingUnit = r.unit;
              patch.priceMinor = r.priceMinor;
              if (r.quantity !== null) patch.quantity = r.quantity;
            }
            if (r.image && actor) patch.imageUrl = imageUrl;
            if (r.stock !== null && r.stock !== current!.inventoryMode) patch.inventoryMode = r.stock;
            if (r.quantity !== null && r.quantity !== current!.quantity) patch.quantity = r.quantity;
            const availabilityChanges = r.available !== null && r.available !== current!.isAvailable;
            if (Object.keys(patch).length === 0 && !availabilityChanges) {
              r.report.action = 'UNCHANGED';
              counts.unchangedProducts += 1;
              return;
            }
            if (Object.keys(patch).length > 0) {
              await this.products.adminUpdateProduct(r.productId, patch, sm, actor ? { userId: actor.userId, role: actor.role, reason: 'IMPORT' } : undefined);
            }
            if (availabilityChanges) {
              if (r.available) await this.products.adminActivateProduct(r.productId, sm);
              else await this.products.adminDeactivateProduct(r.productId, sm);
            }
            r.report.action = 'UPDATE';
            counts.updatedProducts += 1;
            if (r.image) counts.photos += 1;
          });
        }
        await this.applyOrder(m, branchId, menuRows, categoryIds, createdIds, counts);
        for (const g of groups) {
          if (g.report.action === 'UNCHANGED') continue;
          await this.savepoint(m, g.report, async (sm) => {
            const productId = byId.get(g.productRef)?.id ?? createdIds.get(lc(g.productRef)) ?? byName.get(lc(g.productRef))?.id ?? menuByName.get(lc(g.productRef))?.productId;
            if (!productId) throw new NotFoundException(`Product "${g.productRef}" was not created (see its Menu row).`);
            await this.options.createOption(
              productId,
              {
                name: g.name,
                ...(g.nameAr ? { nameAr: g.nameAr } : {}),
                isRequired: g.isRequired,
                allowsMultiple: g.allowsMultiple,
                ...(g.minSelections !== undefined ? { minSelections: g.minSelections } : {}),
                ...(g.maxSelections !== undefined ? { maxSelections: g.maxSelections } : {}),
                values: g.values.map((v) => ({ name: v.name, ...(v.nameAr ? { nameAr: v.nameAr } : {}), priceDeltaMinor: v.priceDeltaMinor })),
              },
              async () => undefined,
              sm,
            );
            g.report.action = 'OPTIONS';
            counts.optionGroups += 1;
          });
        }
        if (!actor || failed()) throw ROLLBACK;
      });
    } catch (err) {
      if (err !== ROLLBACK) throw err;
    }
    if (failed()) return { status: 'FAILED', counts, rows: allReports() };
    return { status: actor ? 'APPLIED' : 'READY', counts, rows: allReports() };
  }

  /**
   * Owner request 2026-12-01: the categoryOrder / order columns. Positions are relative: a row's number places it among its category's
   * products (or a category among the branch's); blank keeps the current position. A list whose order changes is renumbered 1, 2, 3…
   * Rows whose position actually changed are reported as updated; an unchanged sheet changes nothing.
   */
  private async applyOrder(
    m: EntityManager,
    branchId: string,
    menuRows: MenuRow[],
    categoryIds: Map<string, string>,
    createdIds: Map<string, string>,
    counts: MenuImportSummary['counts'],
  ): Promise<void> {
    const bump = (r: MenuRow) => {
      if (r.report.action !== 'UNCHANGED') return;
      r.report.action = 'UPDATE';
      counts.unchangedProducts -= 1;
      counts.updatedProducts += 1;
    };
    const reorder = async (table: 'products' | 'product_categories', current: string[], wanted: Map<string, number>): Promise<Set<string>> => {
      const pos = new Map(current.map((id, i) => [id, i + 1]));
      const next = [...current].sort((a, b) => (wanted.get(a) ?? pos.get(a)!) - (wanted.get(b) ?? pos.get(b)!) || (wanted.has(a) ? 0 : 1) - (wanted.has(b) ? 0 : 1) || pos.get(a)! - pos.get(b)!);
      const moved = new Set(next.filter((id, i) => current[i] !== id));
      if (moved.size > 0) {
        await m.query(`UPDATE ${table} t SET sort_order = o.ord, updated_at = now() FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord) WHERE t.id = o.id`, [next]);
      }
      return moved;
    };
    const productIdOf = (r: MenuRow) => r.productId ?? (r.name ? createdIds.get(lc(r.name)) : undefined);
    const failedRow = (r: MenuRow) => r.report.errors.length > 0;

    // categories
    const catWanted = new Map<string, number>();
    for (const r of menuRows) if (!failedRow(r) && r.category && r.categoryOrder !== null && categoryIds.get(lc(r.category))) catWanted.set(categoryIds.get(lc(r.category))!, r.categoryOrder);
    if (catWanted.size > 0) {
      const cats: Array<{ id: string }> = await m.query(
        `SELECT id FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL ORDER BY sort_order, created_at DESC, id`, [branchId]);
      const moved = await reorder('product_categories', cats.map((c) => c.id), catWanted);
      const flagged = new Set<string>();
      for (const r of menuRows) {
        const cid = r.category ? categoryIds.get(lc(r.category)) : undefined;
        if (cid && moved.has(cid) && !flagged.has(cid)) { flagged.add(cid); bump(r); }
      }
    }

    // products, per category
    const byCategory = new Map<string, Map<string, MenuRow>>();
    for (const r of menuRows) {
      const pid = productIdOf(r);
      if (failedRow(r) || r.order === null || !pid) continue;
      const [row] = await m.query(`SELECT category_id FROM products WHERE id = $1`, [pid]);
      if (!row) continue;
      byCategory.set(row.category_id, (byCategory.get(row.category_id) ?? new Map()).set(pid, r));
    }
    for (const [categoryId, rows] of byCategory) {
      const list: Array<{ id: string }> = await m.query(
        `SELECT id FROM products WHERE category_id = $1 AND deleted_at IS NULL ORDER BY sort_order, created_at DESC, id`, [categoryId]);
      const moved = await reorder('products', list.map((p) => p.id), new Map([...rows].map(([pid, r]) => [pid, r.order!])));
      for (const [pid, r] of rows) if (moved.has(pid)) bump(r);
    }
  }

  /** Runs one row in a savepoint: its error is recorded on the row and the rest of the import continues (the whole thing is rolled back later). */
  private async savepoint(m: EntityManager, report: MenuImportRowReport, fn: (m: EntityManager) => Promise<void>): Promise<void> {
    try {
      await m.transaction(fn);
    } catch (err: any) {
      const msg = err?.response?.message ?? err?.message ?? 'Unexpected error.';
      report.errors.push(Array.isArray(msg) ? msg.join(', ') : String(msg));
    }
  }

  private async ensureCategories(m: EntityManager, branchId: string, rows: MenuRow[], _applying: boolean, counts: MenuImportSummary['counts']): Promise<Map<string, string>> {
    const existing: Array<{ id: string; name: string; sort_order: number }> = await m.query(
      `SELECT id, name, sort_order FROM product_categories WHERE vendor_branch_id = $1 AND deleted_at IS NULL`,
      [branchId],
    );
    const map = new Map(existing.map((c) => [lc(c.name), c.id]));
    let order = existing.reduce((mx, c) => Math.max(mx, c.sort_order ?? 0), 0);
    for (const r of rows) {
      if (!r.category || map.has(lc(r.category))) continue;
      const created = await this.products.adminCreateCategory({ vendorBranchId: branchId, name: r.category, ...(r.categoryAr ? { nameAr: r.categoryAr } : {}), sortOrder: ++order }, m);
      map.set(lc(r.category), created.id);
      counts.newCategories += 1;
    }
    return map;
  }

  // ================================================================== parsing

  private unpack(upload: Buffer): { workbook: XLSX.WorkBook; photos: Map<string, { name: string; content: Uint8Array }> | null } {
    if (upload.length > MENU_IMPORT_MAX_UPLOAD_BYTES) throw this.bad('FILE_TOO_LARGE', 'The upload is larger than 60 MB.');
    if (upload.length < 4 || upload[0] !== 0x50 || upload[1] !== 0x4b) throw this.bad('INVALID_FILE', 'Upload an Excel .xlsx file, or a .zip with the .xlsx and the photos.');
    let container: any;
    try {
      container = XLSX.CFB.read(upload, { type: 'buffer' });
    } catch {
      throw this.bad('INVALID_FILE', 'The file could not be opened. Upload an Excel .xlsx file, or a .zip with the .xlsx and the photos.');
    }
    const entries: Array<{ path: string; name: string; content: Uint8Array }> = [];
    container.FileIndex.forEach((f: any, i: number) => {
      if (f.type === 2 && f.content && f.content.length > 0) entries.push({ path: container.FullPaths[i], name: f.name, content: f.content });
    });
    const isWorkbook = entries.some((e) => e.path.endsWith('[Content_Types].xml'));
    if (isWorkbook) return { workbook: this.readWorkbook(upload), photos: null };
    const books = entries.filter((e) => /\.xlsx$/i.test(e.name) && !e.name.startsWith('~$') && !e.path.includes('__MACOSX'));
    if (books.length !== 1) throw this.bad('ZIP_NEEDS_ONE_XLSX', `The .zip must contain exactly one .xlsx file (found ${books.length}).`);
    const photos = new Map<string, { name: string; content: Uint8Array }>();
    for (const e of entries) {
      if (e.path.includes('__MACOSX') || e.name.startsWith('.')) continue;
      if (/\.(jpe?g|png|webp)$/i.test(e.name)) photos.set(lc(e.name), { name: e.name, content: e.content });
    }
    return { workbook: this.readWorkbook(Buffer.from(books[0].content)), photos };
  }

  private readWorkbook(buffer: Buffer): XLSX.WorkBook {
    try {
      return XLSX.read(buffer, { type: 'buffer' });
    } catch {
      throw this.bad('INVALID_WORKBOOK', 'The Excel file could not be read.');
    }
  }

  /** Rows of a sheet keyed by column key. Row 1 = headers ("key | Arabic"); an optional row 2 of English hints is skipped. */
  private sheetRows(wb: XLSX.WorkBook, sheetName: string, cols: Col[], required: boolean): Array<{ rowNumber: number; v: Record<string, any> }> {
    const name = wb.SheetNames.find((n) => lc(n) === lc(sheetName));
    if (!name) {
      if (required) throw this.bad('MISSING_SHEET', `The "${sheetName}" sheet is missing. Download a fresh template.`);
      return [];
    }
    const raw = XLSX.utils.sheet_to_json<any[]>(wb.Sheets[name], { header: 1, defval: null, raw: true });
    if (raw.length === 0) return [];
    const header = (raw[0]).map((h) => (h === null || h === undefined ? '' : lc(String(h).split('|')[0])));
    const index = new Map<string, number>();
    for (const c of cols) {
      const at = header.indexOf(lc(c.key));
      if (at >= 0) index.set(c.key, at);
    }
    const missing = cols.filter((c) => !index.has(c.key)).map((c) => c.key);
    const essential = sheetName === 'Menu' ? ['productId', 'category', 'name', 'price'] : ['product', 'group', 'choice'];
    const missingEssential = missing.filter((k) => essential.includes(k));
    if (missingEssential.length > 0) throw this.bad('INVALID_HEADER', `The "${sheetName}" sheet is missing the column(s): ${missingEssential.join(', ')}. Download a fresh template.`);
    const hintRow = raw.length > 1 && cols.some((c) => index.has(c.key) && raw[1]?.[index.get(c.key)!] === c.en);
    const out: Array<{ rowNumber: number; v: Record<string, any> }> = [];
    for (let i = hintRow ? 2 : 1; i < raw.length; i++) {
      const row = raw[i];
      const v: Record<string, any> = {};
      let any = false;
      for (const c of cols) {
        const at = index.get(c.key);
        const cell = at === undefined ? null : row?.[at];
        const value = cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '') ? null : cell;
        v[c.key] = value;
        if (value !== null) any = true;
      }
      if (any) out.push({ rowNumber: i + 1, v });
    }
    return out;
  }

  private parseMenu(wb: XLSX.WorkBook): MenuRow[] {
    const rows = this.sheetRows(wb, 'Menu', MENU_COLS, true);
    if (rows.length > MAX_MENU_ROWS) throw this.bad('TOO_MANY_ROWS', `At most ${MAX_MENU_ROWS} products per upload.`);
    return rows.map(({ rowNumber, v }) => {
      const errors: string[] = [];
      const str = (k: string, max: number) => {
        if (v[k] === null) return null;
        const s = String(v[k]).trim();
        if (s.length > max) errors.push(`${k} is longer than ${max} characters.`);
        return s;
      };
      const productId = str('productId', 36);
      if (productId && !/^[0-9a-f-]{36}$/i.test(productId)) errors.push('productId is not valid. Leave it empty for a new product.');
      const name = str('name', 150);
      const category = str('category', 100);
      const r: MenuRow = {
        rowNumber,
        productId,
        category,
        categoryAr: str('categoryAr', 100),
        categoryOrder: this.position(v.categoryOrder, 'categoryOrder', errors),
        order: this.position(v.order, 'order', errors),
        name,
        nameAr: str('nameAr', 150),
        description: str('description', 2000),
        descriptionAr: str('descriptionAr', 2000),
        priceMinor: this.money(v.price, 'price', errors, false),
        unit: this.choice(v.unit, { PIECE: PricingUnit.PIECE, WEIGHT: PricingUnit.WEIGHT, KG: PricingUnit.WEIGHT, 'قطعة': PricingUnit.PIECE, 'وزن': PricingUnit.WEIGHT, 'كيلو': PricingUnit.WEIGHT }, 'unit', errors),
        stock: this.choice(v.stock, { OPEN: InventoryMode.OPEN, TRACKED: InventoryMode.TRACKED, 'مفتوح': InventoryMode.OPEN, 'محدود': InventoryMode.TRACKED }, 'stock', errors),
        quantity: null,
        quantityRaw: v.quantity,
        available: this.bool(v.available, 'available', errors),
        image: str('image', 200),
        report: { sheet: 'Menu', rowNumber, label: name ?? productId, action: productId ? 'UPDATE' : 'CREATE', errors },
      };

      if (!productId) {
        if (!name) errors.push('name (English) is required for a new product.');
        if (!r.nameAr) errors.push('nameAr (Arabic name) is required for a new product — the app is Arabic and English.');
        if (!category) errors.push('category is required for a new product.');
        if (r.priceMinor === null && v.price === null) errors.push('price is required for a new product.');
      }
      if (r.priceMinor !== null && r.priceMinor < 1) errors.push('price must be more than 0.');
      if (r.stock === InventoryMode.TRACKED && v.quantity === null && !productId) errors.push('stock TRACKED needs a quantity.');
      if (r.image && /[\\/]/.test(r.image)) r.image = r.image.split(/[\\/]/).pop()!;
      return r;
    });
  }

  private parseOptions(wb: XLSX.WorkBook): OptionGroupPlan[] {
    const rows = this.sheetRows(wb, 'Options', OPTION_COLS, false);
    if (rows.length > MAX_OPTION_ROWS) throw this.bad('TOO_MANY_ROWS', `At most ${MAX_OPTION_ROWS} option rows per upload.`);
    const groups: OptionGroupPlan[] = [];
    const byKey = new Map<string, OptionGroupPlan>();
    for (const { rowNumber, v } of rows) {
      const errors: string[] = [];
      const product = v.product === null ? null : String(v.product).trim();
      const group = v.group === null ? null : String(v.group).trim();
      const choice = v.choice === null ? null : String(v.choice).trim();
      if (!product || !group || !choice) {
        groups.push({ productRef: product ?? '', rowNumber, name: group ?? '', nameAr: null, isRequired: false, allowsMultiple: false, values: [], report: { sheet: 'Options', rowNumber, label: group, action: 'SKIP', errors: ['product, group and choice are all required on every Options row.'] } });
        continue;
      }
      const key = `${lc(product)}\u0000${lc(group)}`;
      let g = byKey.get(key);
      if (v.choiceAr === null) errors.push(`Row ${rowNumber}: choiceAr (Arabic) is required.`);
      if (!g) {
        g = { productRef: product, rowNumber, name: group, nameAr: v.groupAr === null ? null : String(v.groupAr).trim(), isRequired: false, allowsMultiple: false, values: [], report: { sheet: 'Options', rowNumber, label: `${product} › ${group}`, action: 'OPTIONS', errors } };
        byKey.set(key, g);
        groups.push(g);
      } else {
        if (errors.length > 0) g.report.errors.push(...errors);
        if (!g.nameAr && v.groupAr !== null) g.nameAr = String(v.groupAr).trim();
      }
      const req = this.bool(v.required, 'required', g.report.errors);
      if (req !== null) g.isRequired = req;
      const mul = this.bool(v.multiple, 'multiple', g.report.errors);
      if (mul !== null) g.allowsMultiple = mul;
      if (v.min !== null) { const n = Number(v.min); if (Number.isInteger(n) && n >= 0) g.minSelections = n; else g.report.errors.push(`Row ${rowNumber}: min must be a whole number.`); }
      if (v.max !== null) { const n = Number(v.max); if (Number.isInteger(n) && n >= 1) g.maxSelections = n; else g.report.errors.push(`Row ${rowNumber}: max must be a whole number, 1 or more.`); }
      const delta = v.extraPrice === null ? 0 : this.money(v.extraPrice, `Row ${rowNumber}: extraPrice`, g.report.errors, true) ?? 0;
      if (g.values.some((x) => lc(x.name) === lc(choice))) g.report.errors.push(`Row ${rowNumber}: the choice "${choice}" is repeated in this group.`);
      g.values.push({ name: choice, nameAr: v.choiceAr === null ? null : String(v.choiceAr).trim(), priceDeltaMinor: delta });
      if (g.values.length > MAX_VALUES_PER_OPTION_GROUP) g.report.errors.push(`A group can have at most ${MAX_VALUES_PER_OPTION_GROUP} choices.`);
    }
    for (const g of groups) if (g.report.action === 'OPTIONS' && !g.nameAr) g.report.errors.push(`Group "${g.name}": groupAr (Arabic group name) is required.`);
    return groups;
  }

  /** A menu position: a whole number 1 or more; blank = keep the current position. */
  private position(cell: any, field: string, errors: string[]): number | null {
    if (cell === null || cell === undefined) return null;
    const n = Number(String(cell).trim());
    if (!Number.isInteger(n) || n < 1 || n > 100000) {
      errors.push(`${field} must be a whole number, 1 or more (or empty to keep the current position).`);
      return null;
    }
    return n;
  }

  /** The branch's current option groups with their choices, in the order the admin page shows them. */
  private async existingOptions(branchId: string): Promise<ExistingGroup[]> {
    const rows: Array<Record<string, any>> = await this.ds.query(
      `SELECT o.id, o.product_id, p.name AS product_name, o.name, o.name_ar, o.is_required, o.allows_multiple, o.min_selections, o.max_selections,
              v.name AS v_name, v.name_ar AS v_name_ar, v.price_delta_minor
         FROM product_options o
         JOIN products p ON p.id = o.product_id AND p.deleted_at IS NULL
         JOIN product_categories c ON c.id = p.category_id
         LEFT JOIN product_option_values v ON v.option_id = o.id AND v.deleted_at IS NULL
        WHERE p.vendor_branch_id = $1 AND o.deleted_at IS NULL
        ORDER BY c.sort_order, c.created_at DESC, p.sort_order, p.created_at DESC, p.id, o.sort_order, o.created_at, o.id, v.sort_order, v.created_at, v.id`,
      [branchId],
    );
    const groups = new Map<string, ExistingGroup>();
    for (const r of rows) {
      let g = groups.get(r.id);
      if (!g) {
        g = { productId: r.product_id, productName: r.product_name, name: r.name, nameAr: r.name_ar, isRequired: r.is_required, allowsMultiple: r.allows_multiple, minSelections: Number(r.min_selections), maxSelections: r.max_selections === null ? null : Number(r.max_selections), values: [] };
        groups.set(r.id, g);
      }
      if (r.v_name !== null) g.values.push({ name: r.v_name, nameAr: r.v_name_ar, priceDeltaMinor: Number(r.price_delta_minor) });
    }
    return [...groups.values()];
  }

  private money(cell: any, field: string, errors: string[], signed: boolean): number | null {
    if (cell === null || cell === undefined) return null;
    const n = typeof cell === 'number' ? cell : Number(String(cell).replace(/[^\d.\-]/g, ''));
    if (!Number.isFinite(n) || (!signed && n < 0)) {
      errors.push(`${field} must be a number in EGP, e.g. 12.50.`);
      return null;
    }
    const minor = Math.round(n * 100);
    if (Math.abs(minor - n * 100) > 0.001) errors.push(`${field} has more than 2 decimals.`);
    return minor;
  }

  private bool(cell: any, field: string, errors: string[]): boolean | null {
    if (cell === null || cell === undefined) return null;
    if (typeof cell === 'boolean') return cell;
    const s = lc(String(cell));
    if (['true', '1', 'yes', 'y', 'نعم', 'متاح'].includes(s)) return true;
    if (['false', '0', 'no', 'n', 'لا', 'غير متاح'].includes(s)) return false;
    errors.push(`${field} must be TRUE or FALSE.`);
    return null;
  }

  private choice<T>(cell: any, map: Record<string, T>, field: string, errors: string[]): T | null {
    if (cell === null || cell === undefined) return null;
    const s = String(cell).trim();
    const hit = map[s.toUpperCase()] ?? map[s];
    if (hit === undefined) errors.push(`${field} must be one of: ${Object.keys(map).filter((k) => /^[A-Z]/.test(k)).join(', ')}.`);
    return hit ?? null;
  }

  private async requireBranch(branchId: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(branchId ?? '')) throw this.bad('BRANCH_REQUIRED', 'vendorBranchId is required.');
    const [row] = await this.ds.query(`SELECT 1 FROM vendor_branches WHERE id = $1 AND deleted_at IS NULL`, [branchId]);
    if (!row) throw new NotFoundException('Branch not found.');
  }

  private bad(code: string, message: string): BadRequestException {
    return new BadRequestException({ message, details: { code } });
  }
}

const INSTRUCTIONS = [
  'HATLY — MENU TEMPLATE / قالب المنيو',
  '',
  'HOW TO USE (English)',
  '1) Sheet "Menu": one row per product, with BOTH the English (name) and Arabic (nameAr) names. Leave productId EMPTY to add a new product. Rows that already have a productId update that product.',
  '2) category: the menu section (e.g. Burgers). A new category name is created automatically. categoryAr is its Arabic name.',
  '3) price: in EGP, e.g. 95 or 12.50 (not piastres). For unit WEIGHT the price is per kilogram.',
  '4) unit: PIECE (sold by piece) or WEIGHT (sold by kg). Empty = PIECE. For an existing product it can change: put the new price (and quantity if TRACKED) on the same row; not while an order with it is unfinished.',
  '5) stock: OPEN (always available, not counted) or TRACKED (counted). TRACKED needs quantity: pieces, or KILOGRAMS for WEIGHT (e.g. 12.5). Empty = OPEN.',
  '6) available: TRUE or FALSE. Empty = TRUE for new products, unchanged for existing ones.',
  '7) Photos: put this .xlsx and the photos (JPG / PNG / WebP, up to 5 MB each) in ONE .zip, write each photo file name in the "image" column, and upload the .zip.',
  '7b) categoryOrder / order: the menu order customers see — the position of the category (1, 2, 3…; the same number on all its rows) and of the product inside its category. Empty = keep the current position.',
  '8) Sheet "Options" (optional): sizes, add-ons… One row per choice. Repeat the product name and group name on each row.',
  '   required TRUE = the customer must choose. multiple TRUE = several choices allowed (min / max). extraPrice = added to the price (can be negative).',
  '   The sheet lists the options already saved. Rows left as they are change nothing; a NEW group name is added. To change a saved group, use the product page (Options → Edit).',
  '9) Upload → "Check file" shows every problem by row. Nothing is saved until you press "Import". If any row has an error, nothing is saved.',
  '10) Do not rename the column headers (row 1). Row 2 is a hint row and is ignored.',
  '',
  'طريقة الاستخدام (عربي)',
  '١) ورقة "Menu": صف لكل منتج. اترك عمود productId فارغًا لإضافة منتج جديد. الصف الذي به productId يعدّل ذلك المنتج.',
  '٢) category: قسم المنيو (مثل برجر). القسم الجديد يُنشأ تلقائيًا. categoryAr هو اسمه بالعربي.',
  '٣) price: بالجنيه مثل 95 أو 12.50. للمنتجات بالوزن السعر لكل كيلو.',
  '٤) unit: PIECE (بالقطعة) أو WEIGHT (بالكيلو). الفارغ = PIECE. يمكن تغييرها لمنتج موجود مع كتابة السعر الجديد (والكمية إن كان محدودًا) في نفس الصف؛ غير ممكن أثناء وجود طلب غير مكتمل به.',
  '٥) stock: OPEN (متاح دائمًا) أو TRACKED (بكمية محسوبة) ويحتاج quantity: عدد القطع، أو الكيلوجرامات للوزن (مثل 12.5).',
  '٦) available: TRUE أو FALSE.',
  '٧) الصور: ضع ملف الإكسل والصور (JPG / PNG / WebP حتى 5 ميجا) في ملف ‎.zip واحد، واكتب اسم ملف الصورة في عمود image، ثم ارفع ملف ‎.zip.',
  '٧ب) categoryOrder / order: ترتيب المنيو كما يراه العميل — ترتيب القسم (1، 2، 3… ونفس الرقم في كل صفوفه) وترتيب المنتج داخل قسمه. الفارغ = يبقى الترتيب الحالي.',
  '٨) ورقة "Options" (اختيارية): الأحجام والإضافات. صف لكل اختيار مع تكرار اسم المنتج والمجموعة في كل صف. الخيارات المحفوظة موجودة في الورقة: تركها كما هي لا يغيّر شيئًا، والمجموعة الجديدة تُضاف، وتعديل المحفوظ من صفحة المنتج.',
  '   required = إجباري، multiple = أكثر من اختيار (min / max)، extraPrice = سعر إضافي (يمكن أن يكون سالبًا).',
  '٩) ارفع الملف ثم "فحص الملف" لرؤية الأخطاء لكل صف. لا يُحفظ شيء قبل الضغط على "استيراد"، وإذا وُجد خطأ لا يُحفظ أي شيء.',
  '١٠) لا تغيّر عناوين الأعمدة في الصف الأول. الصف الثاني للإرشاد ويتم تجاهله.',
];
