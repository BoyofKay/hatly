import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Owner request 2026-12-06 (Production menus, data only; no schema change):
 *  1. Tarweqa: "Removable Ingredients | مكونات يمكن إزالتها" on every item whose description lists ingredients, following the other
 *     restaurants (Bitro, Crispo, …): optional, several allowed (max = number of choices), free "Without X | بدون X" choices in the
 *     order the description names them. The main meats stay; toppings, cheeses, sauces, vegetables and side fries can be removed.
 *     Items with no ingredient list, or made only of meats (Pure Chicken Mix, Mixed Meats, Joker), get none.
 *  2. Mama Crepe: "Extras | إضافات" with one choice "Mozzarella | موتزاريلا" at 30 EGP (the store's own "Extra Mozzarella" price) on
 *     every item in Crepes and Mixed Crepes: optional, several allowed, max 1.
 * Items are matched by their Production ids (QA is a copy), so any other database is untouched. An item that is gone, or already
 * has a group with that name, is skipped, so running it again changes nothing. New groups go after the item's existing groups.
 * Rollback: `down()` removes these groups from these items.
 */
type Choice = [en: string, ar: string];

const TARWEQA_REMOVABLE: Array<[productId: string, choices: Choice[]]> = [
  ['9c6cb3c5-9e2e-49f5-af5a-c42148ba75ea', [['Without lettuce', 'بدون خس'], ['Without onion', 'بدون بصل'], ['Without pickles', 'بدون خيار مخلل'], ['Without house sauce', 'بدون صوص سري'], ['Without cheddar', 'بدون شيدر'], ['Without fries', 'بدون بطاطس']]], // Classic Beef Burger | برجر كلاسيك بيف
  ['4906571f-efb9-4553-8345-7e4f90540651', [['Without lettuce', 'بدون خس'], ['Without onion', 'بدون بصل'], ['Without pickles', 'بدون خيار مخلل'], ['Without house sauce', 'بدون صوص سري'], ['Without cheddar', 'بدون شيدر'], ['Without fries', 'بدون بطاطس']]], // Smoky Beef Burger | برجر سموكي بيف
  ['257f7da0-542a-4371-8f46-495571e15d0d', [['Without lettuce', 'بدون خس'], ['Without onion', 'بدون بصل'], ['Without pickles', 'بدون خيار مخلل'], ['Without house sauce', 'بدون صوص سري'], ['Without cheddar', 'بدون شيدر'], ['Without fries', 'بدون بطاطس']]], // Tarweqa Beef Burger | برجر ترويقة بيف
  ['308e9d5c-295c-4df7-9e5f-fcdee6e5be2a', [['Without lettuce', 'بدون خس'], ['Without pickles', 'بدون خيار مخلل'], ['Without cheddar sauce', 'بدون صوص شيدر'], ['Without ranch', 'بدون رانش'], ['Without fries', 'بدون بطاطس']]], // Classic Chicken Burger | برجر كلاسيك تشيكن
  ['d3d396e1-0725-4d1b-aa5a-659f2bc5d4f8', [['Without lettuce', 'بدون خس'], ['Without pickles', 'بدون خيار مخلل'], ['Without cheddar sauce', 'بدون صوص شيدر'], ['Without Big Tasty sauce', 'بدون صوص بيج تيستي'], ['Without ranch', 'بدون رانش'], ['Without house sauce', 'بدون صوص سري'], ['Without fries', 'بدون بطاطس']]], // Smoky Chicken Burger | برجر سموكي تشيكن
  ['2f8760e0-eef2-473c-93d4-0843896d1bd1', [['Without lettuce', 'بدون خس'], ['Without pickles', 'بدون خيار مخلل'], ['Without ranch', 'بدون رانش'], ['Without cheddar', 'بدون شيدر'], ['Without fries', 'بدون بطاطس']]], // Tarweqa Chicken Burger | برجر ترويقة تشيكن
  ['c544b3b2-b0de-49ca-a005-6b5b992e2aa0', [['Without cheddar', 'بدون شيدر'], ['Without house sauce', 'بدون صوص سري'], ['Without sweet chili sauce', 'بدون سويت تشلي']]], // Sweet Fried Mix Crepe | كريب ميكس سويت فرايد
  ['10f772b6-febd-450b-840c-6e3d8d7dc3f9', [['Without Big Tasty sauce', 'بدون صوص بيج تيستي']]], // Smoked Chicken Mix Crepe | كريب ميكس فراخ مدخن
  ['b8e60133-26cc-4f0a-9109-9791ec69f307', [['Without mixed cheese', 'بدون ميكس جبن']]], // VIP Mix Crepe | كريب ميكس VIP
  ['560164e9-ade6-469a-a3d2-8e7f45858793', [['Without mixed cheese', 'بدون ميكس جبن'], ['Without assorted sauces', 'بدون ميكس صوص']]], // Tarweqa Special Mix Crepe | كريب ميكس ترويقة
  ['e7fec71e-d4c4-48ef-81c7-1a299f869a9d', [['Without assorted sauces', 'بدون ميكس صوص']]], // Al-Hoot Special Mix Crepe | كريب ميكس الحوت
];

const MAMA_CREPE_ITEMS: string[] = [
  'eb8f6dc6-f54a-40cd-8f4b-a02c6b62d269', // Breaded Chicken Crepe | كريب بانيه
  'b43ee370-6bcd-42a5-a330-65a3916adbff', // Mozzarella Crepe | كريب موتزاريلا
  'a04099d7-0937-4a00-bd5c-85d83d3a5e19', // Mixed Cheese Crepe | كريب مكس جبن
  'b49c73f6-90fb-47cb-b998-702ffc952255', // Fries Crepe | كريب بطاطس
  'a855f82d-62cf-444a-9b6a-7e1997fa6ad3', // Tadbeela Breaded Chicken Crepe | كريب بانيه تدبيلة
  '6c086c25-cdfb-4fde-8589-b9c9ad5fa294', // Shish Tawook Crepe | كريب شيش
  '965a677a-2e35-43a3-8d6d-5df041eee2bd', // Chicken Strips Crepe | كريب استربس
  '8e23973f-049b-4fa0-a0c0-480ad111c04e', // Cordon Bleu Crepe | كريب كوردن بلو
  'bfb52d82-21c6-41b0-8647-876cb6f3853d', // Chicken Shawarma Crepe | كريب شاورما فراخ
  '5b9548d3-38f4-4748-94b8-232b917d9f24', // Chicken Fajita Crepe | كريب فاهيتا فراخ
  'dc33b190-8136-4445-9bd0-61a094a85887', // Shish Tawook and Chicken Strips Crepe | كريب شيش استربس
  '80b73284-e3f6-45a5-b317-e7a7f300f517', // Hot Dog Crepe | كريب سوسيس
  'ed2c1ef0-4bf6-4966-beaf-1e079dea39d6', // Burger Crepe | كريب برجر
  '95e24f99-c769-41f0-89ff-69ee93916cc4', // Burger and Hot Dog Crepe | كريب برجر سوسيس
  '38371091-c49b-45a4-92d5-78758f091c56', // Beef Shawarma Crepe | كريب شاورما لحم
  '2ffdcc66-af06-4af5-8fee-a3e608cfb5c5', // Beef Fajita Crepe | كريب فاهيتا لحم
  '10b876d9-f87f-4e41-9623-575647d0b2d6', // Shrimp Crepe | كريب جمبري
  'a1ead65b-aaeb-40e2-8710-be1d36e020b2', // Mama Ghaddini Crepe | كريب ماما غديني
  '0d7388f3-8840-4017-91bc-39957408e90d', // Mama Ashini Crepe | كريب ماما عشيني
  'd62f3495-f8e0-4163-941d-4d95a3c1e1c1', // Zaghzagh Kershak Crepe | كريب زغزغ كرشك
  'c91ed4cb-7af5-4f66-8c8c-ea9f78835885', // Dallaa Nafsak Crepe | كريب دلع نفسك
  '1d6c6514-aadd-445c-954e-981697f04fa6', // Super Mama Crepe | كريب سوبر ماما
  'a898511e-b0dd-43bb-91c5-80741c2cd68c', // El Ekhteraa Crepe | كريب الاختراع
  '43813a0c-4971-48f1-8476-03fd79e4509f', // Kateba 999 Crepe | كريب كتيبة 999
  '641b3226-d277-4213-886e-3698efb80823', // El Medalaa Crepe | كريب المدعلة
];

const REMOVABLE = { en: 'Removable Ingredients', ar: 'مكونات يمكن إزالتها' };
const EXTRAS = { en: 'Extras', ar: 'إضافات' };
const MOZZARELLA: Choice = ['Mozzarella', 'موتزاريلا'];
const MOZZARELLA_PRICE_MINOR = 3000;

export class TarweqaRemovableMamaCrepeExtras1700012100000 implements MigrationInterface {
  name = 'TarweqaRemovableMamaCrepeExtras1700012100000';

  public async up(q: QueryRunner): Promise<void> {
    for (const [productId, choices] of TARWEQA_REMOVABLE) {
      await addGroup(q, productId, REMOVABLE, choices.map((c) => [c, 0]));
    }
    for (const productId of MAMA_CREPE_ITEMS) {
      await addGroup(q, productId, EXTRAS, [[MOZZARELLA, MOZZARELLA_PRICE_MINOR]]);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    // Only groups that still hold nothing but this migration's choices, so a group an admin built by hand is never removed.
    const remove = async (ids: string[], name: string, choices: string[]) => {
      await q.query(
        `DELETE FROM product_options o
          WHERE o.product_id = ANY($1::uuid[]) AND o.name = $2::varchar
            AND NOT EXISTS (SELECT 1 FROM product_option_values v WHERE v.option_id = o.id AND NOT (v.name = ANY($3::varchar[])))`,
        [ids, name, choices],
      );
    };
    await remove(TARWEQA_REMOVABLE.map(([id]) => id), REMOVABLE.en, [...new Set(TARWEQA_REMOVABLE.flatMap(([, c]) => c.map(([en]) => en)))]);
    await remove(MAMA_CREPE_ITEMS, EXTRAS.en, [MOZZARELLA[0]]);
  }
}

async function addGroup(q: QueryRunner, productId: string, group: { en: string; ar: string }, values: Array<[Choice, number]>): Promise<void> {
  const rows: Array<{ id: string }> = await q.query(
    `INSERT INTO product_options (product_id, name, name_ar, is_required, allows_multiple, min_selections, max_selections, sort_order)
     SELECT p.id, $2::varchar, $3::varchar, false, true, 0, $4::int,
            coalesce((SELECT max(o.sort_order) + 1 FROM product_options o WHERE o.product_id = p.id AND o.deleted_at IS NULL), 0)
       FROM products p
      WHERE p.id = $1::uuid AND p.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM product_options o WHERE o.product_id = p.id AND o.deleted_at IS NULL AND lower(o.name) = lower($2::varchar))
     RETURNING id`,
    [productId, group.en, group.ar, values.length],
  );
  if (rows.length === 0) return;
  let order = 0;
  for (const [[en, ar], priceMinor] of values) {
    await q.query(
      `INSERT INTO product_option_values (option_id, name, name_ar, price_delta_minor, sort_order) VALUES ($1, $2, $3, $4, $5)`,
      [rows[0].id, en, ar, priceMinor, order++],
    );
  }
}
