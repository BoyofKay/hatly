import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * PD-059 (owner 2026-12-24): automatic customer messages.
 * - auto_message_rules: one row per automatic message (cart reminders, voucher ending, favourite-store offer, never ordered, idle, rating
 *   popup). Every rule starts OFF: the owner turns each on from the admin panel after checking its text.
 * * - auto_message_settings: one row: daily limit for promotional messages, quiet hours (Cairo), pause-all.
 * - auto_message_sends: one row per customer, rule and subject (cart activity, voucher code, offer, order), so nothing is sent twice.
 * - users.marketing_push_opt_out: the customer's "Offers & reminders" switch (order updates are never affected).
 */
export class AutomaticMessages1700015000000 implements MigrationInterface {
  name = 'AutomaticMessages1700015000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`SET LOCAL lock_timeout = '5s'`);
    await q.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_push_opt_out" boolean NOT NULL DEFAULT false`);
    await q.query(`
      CREATE TABLE "auto_message_rules" (
        "key" varchar(30) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT false,
        "delay_minutes" integer NOT NULL,
        "title_en" varchar(60) NOT NULL,
        "title_ar" varchar(60) NOT NULL,
        "body_en" varchar(240) NOT NULL,
        "body_ar" varchar(240) NOT NULL,
        "image_url" varchar(500),
        "deep_link" varchar(200),
        "updated_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auto_message_rules" PRIMARY KEY ("key"),
        CONSTRAINT "chk_auto_message_rules_delay" CHECK ("delay_minutes" BETWEEN 1 AND 129600)
      )`);
    await q.query(`
      CREATE TABLE "auto_message_settings" (
        "id" smallint NOT NULL DEFAULT 1,
        "daily_promo_limit" smallint NOT NULL DEFAULT 1,
        "quiet_start_hour" smallint NOT NULL DEFAULT 1,
        "quiet_end_hour" smallint NOT NULL DEFAULT 10,
        "paused" boolean NOT NULL DEFAULT false,
        "updated_by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auto_message_settings" PRIMARY KEY ("id"),
        CONSTRAINT "chk_auto_message_settings_one_row" CHECK ("id" = 1),
        CONSTRAINT "chk_auto_message_settings_limit" CHECK ("daily_promo_limit" BETWEEN 0 AND 5),
        CONSTRAINT "chk_auto_message_settings_hours" CHECK ("quiet_start_hour" BETWEEN 0 AND 23 AND "quiet_end_hour" BETWEEN 0 AND 23)
      )`);
    await q.query(`INSERT INTO "auto_message_settings" ("id") VALUES (1)`);
    await q.query(`
      CREATE TABLE "auto_message_sends" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "rule_key" varchar(30) NOT NULL REFERENCES "auto_message_rules"("key"),
        "customer_user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "subject_key" varchar(80) NOT NULL,
        "status" varchar(20) NOT NULL,
        "inbox_message_id" uuid REFERENCES "customer_inbox_messages"("id") ON DELETE SET NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auto_message_sends" PRIMARY KEY ("id"),
        CONSTRAINT "chk_auto_message_sends_status" CHECK ("status" IN ('SENT', 'SHOWN', 'DISMISSED', 'TEST'))
      )`);
    await q.query(`CREATE UNIQUE INDEX "UQ_auto_message_sends_once" ON "auto_message_sends" ("rule_key", "customer_user_id", "subject_key")`);
    await q.query(`CREATE INDEX "IDX_auto_message_sends_customer_day" ON "auto_message_sends" ("customer_user_id", "created_at")`);
    await q.query(`CREATE INDEX "IDX_auto_message_sends_rule_created" ON "auto_message_sends" ("rule_key", "created_at")`);
    await q.query(`CREATE INDEX "IDX_inbox_created_broadcast" ON "customer_inbox_messages" ("created_at") WHERE "broadcast_id" IS NOT NULL`);
    await q.query(`CREATE INDEX "IDX_carts_active_updated" ON "carts" ("updated_at") WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL`);
    await q.query(`
      INSERT INTO "auto_message_rules" ("key", "delay_minutes", "title_en", "title_ar", "body_en", "body_ar", "deep_link") VALUES
      ('CART_1', 30, 'Your cart is waiting 🛒', 'سلتك مستنياك 🛒', 'Your order from {store} is one tap away.', 'طلبك من {store} على بُعد ضغطة واحدة.', 'cart'),
      ('VOUCHER_ENDING', 1440, 'Your voucher ends soon ⏰', 'قسيمتك قربت تخلص ⏰', 'Use it on your next order before it ends.', 'استخدمها في طلبك الجاي قبل ما تخلص.', 'vouchers'),
      ('CART_2', 180, 'Still thinking about it? 😋', 'لسه بتفكر؟ 😋', 'Your items from {store} are still in your cart.', 'حاجتك من {store} لسه في السلة.', 'cart'),
      ('FAVOURITE_OFFER', 1440, 'New offer at {store} 🎉', 'عرض جديد من {store} 🎉', 'One of your favourite stores has a new offer. Take a look!', 'متجر من مفضلاتك نزّل عرض جديد. شوفه!', NULL),
      ('NEVER_ORDERED', 1440, 'Your first order is waiting 🎁', 'أول طلب ليك مستنيك 🎁', 'Order from any store and we bring it to your door.', 'اطلب من أي مكان وإحنا نوصّله لحد بابك.', 'home'),
      ('IDLE', 20160, 'We miss you 💛', 'وحشتنا 💛', 'See today''s offers on Hatly.', 'شوف عروض النهارده على هاتلي.', 'offers'),
      ('RATING', 30, 'How was your order?', 'إيه رأيك في طلبك؟', 'Rate the store and the driver, it takes a few seconds.', 'قيّم المتجر والطيار، مش هتاخد غير ثواني.', NULL)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_carts_active_updated"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_inbox_created_broadcast"`);
    await q.query(`DROP TABLE IF EXISTS "auto_message_sends"`);
    await q.query(`DROP TABLE IF EXISTS "auto_message_settings"`);
    await q.query(`DROP TABLE IF EXISTS "auto_message_rules"`);
    await q.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "marketing_push_opt_out"`);
  }
}
