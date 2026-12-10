import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F-17 (owner 2026-12-10): Wasaly ("وصّلي لمكان") requests.
 *
 * `wasaly_consents` — what the customer accepted before placing a Wasaly request: the forbidden-items groups and "Hatly is not responsible
 * for the transferred goods". One row per order, written in the same transaction as the order. It keeps the exact text the customer saw
 * (`text_snapshot` + its SHA-256), the version, the ticked groups, when, and the request metadata (IP, user agent, app version, platform,
 * language) plus the customer's name and phone at that moment, so the record stands on its own even after the account is anonymised.
 * Append-only: a trigger refuses every UPDATE and DELETE.
 *
 * `order_pickup_photos` — at least one photo of the item, taken by the driver at pickup, for every Wasaly part of an order. `photo_url`
 * is nullable only so the 90-day attachment retention (owner 2026-11-28) can clear it like the proof-of-delivery photo.
 *
 * Additive. `down` drops both tables (the consent records go with them: never run it on Production).
 */
export class WasalyConsentAndPickupPhotos1700013000000 implements MigrationInterface {
  name = 'WasalyConsentAndPickupPhotos1700013000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "wasaly_consents" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "customer_id" uuid NOT NULL,
        "consent_version" varchar(40) NOT NULL,
        "text_sha256" char(64) NOT NULL,
        "text_snapshot" jsonb NOT NULL,
        "accepted_group_codes" text[] NOT NULL,
        "accepted_at" timestamptz NOT NULL DEFAULT now(),
        "ip_address" varchar(64) NULL,
        "user_agent" varchar(300) NULL,
        "app_version" varchar(20) NULL,
        "platform" varchar(20) NULL,
        "locale" varchar(10) NULL,
        "customer_name_snapshot" varchar(200) NULL,
        "customer_phone_snapshot" varchar(30) NULL,
        CONSTRAINT "PK_wasaly_consents" PRIMARY KEY ("id"),
        CONSTRAINT "UQ_wasaly_consents_order" UNIQUE ("order_id"),
        CONSTRAINT "FK_wasaly_consents_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_wasaly_consents_customer" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT,
        CONSTRAINT "chk_wasaly_consents_groups" CHECK (cardinality("accepted_group_codes") > 0)
      );
      CREATE INDEX "IDX_wasaly_consents_customer" ON "wasaly_consents" ("customer_id", "accepted_at");

      CREATE FUNCTION wasaly_consents_immutable() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'wasaly_consents is append-only (% refused)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER wasaly_consents_no_update_delete
        BEFORE UPDATE OR DELETE ON "wasaly_consents"
        FOR EACH ROW EXECUTE FUNCTION wasaly_consents_immutable();

      CREATE TABLE "order_pickup_photos" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "order_vendor_segment_id" uuid NOT NULL,
        "driver_id" uuid NOT NULL,
        "photo_url" varchar(500) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_order_pickup_photos" PRIMARY KEY ("id"),
        CONSTRAINT "FK_order_pickup_photos_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_order_pickup_photos_segment" FOREIGN KEY ("order_vendor_segment_id") REFERENCES "order_vendor_segments"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_order_pickup_photos_driver" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT
      );
      CREATE UNIQUE INDEX "UQ_order_pickup_photos_segment_url" ON "order_pickup_photos" ("order_vendor_segment_id", "photo_url") WHERE "photo_url" IS NOT NULL;
      CREATE INDEX "IDX_order_pickup_photos_order" ON "order_pickup_photos" ("order_id");
      CREATE INDEX "IDX_order_pickup_photos_driver" ON "order_pickup_photos" ("driver_id");
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DROP TABLE "order_pickup_photos";
      DROP TABLE "wasaly_consents";
      DROP FUNCTION IF EXISTS wasaly_consents_immutable();
    `);
  }
}
