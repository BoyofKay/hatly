import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F-17 (owner 2026-12-10): Wasaly ("وصّلي لمكان") requests.
 *
 * `wasaly_consents` — what the customer accepted before placing a Wasaly request: the forbidden-items groups and "Hatly is not responsible
 * for the transferred goods". One row per order, written in the same transaction as the order. It keeps the exact text the customer saw
 * (`text_snapshot` + its SHA-256), the version, the ticked groups, when, and the request metadata (IP, user agent, app version, platform,
 * language) plus the customer's name and phone at that moment, so the record stands on its own even after the account is anonymised.
 * Append-only: a trigger refuses every DELETE, TRUNCATE and UPDATE — except one that only CLEARS (sets to NULL) the personal details
 * (name, phone, IP, user agent), so a privacy erase decided later stays possible without touching the legal part (text, hash, version, time).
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
        CONSTRAINT "chk_wasaly_consents_groups" CHECK (cardinality("accepted_group_codes") > 0),
        CONSTRAINT "chk_wasaly_consents_sha256" CHECK ("text_sha256" ~ '^[0-9a-f]{64}$')
      );
      CREATE INDEX "IDX_wasaly_consents_customer" ON "wasaly_consents" ("customer_id", "accepted_at");

      CREATE FUNCTION wasaly_consents_immutable() RETURNS trigger AS $$
      BEGIN
        -- The only change allowed: clearing personal details (each one kept or set to NULL), nothing else.
        IF TG_OP = 'UPDATE'
           AND (NEW.id, NEW.order_id, NEW.customer_id, NEW.consent_version, NEW.text_sha256, NEW.text_snapshot, NEW.accepted_group_codes,
                NEW.accepted_at, NEW.app_version, NEW.platform, NEW.locale)
               IS NOT DISTINCT FROM
               (OLD.id, OLD.order_id, OLD.customer_id, OLD.consent_version, OLD.text_sha256, OLD.text_snapshot, OLD.accepted_group_codes,
                OLD.accepted_at, OLD.app_version, OLD.platform, OLD.locale)
           AND (NEW.customer_name_snapshot IS NULL OR NEW.customer_name_snapshot IS NOT DISTINCT FROM OLD.customer_name_snapshot)
           AND (NEW.customer_phone_snapshot IS NULL OR NEW.customer_phone_snapshot IS NOT DISTINCT FROM OLD.customer_phone_snapshot)
           AND (NEW.ip_address IS NULL OR NEW.ip_address IS NOT DISTINCT FROM OLD.ip_address)
           AND (NEW.user_agent IS NULL OR NEW.user_agent IS NOT DISTINCT FROM OLD.user_agent) THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'wasaly_consents is append-only (% refused)', TG_OP USING ERRCODE = 'integrity_constraint_violation';
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER wasaly_consents_no_update_delete
        BEFORE UPDATE OR DELETE ON "wasaly_consents"
        FOR EACH ROW EXECUTE FUNCTION wasaly_consents_immutable();
      CREATE TRIGGER wasaly_consents_no_truncate
        BEFORE TRUNCATE ON "wasaly_consents"
        FOR EACH STATEMENT EXECUTE FUNCTION wasaly_consents_immutable();

      CREATE TABLE "order_pickup_photos" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "order_vendor_segment_id" uuid NOT NULL,
        "driver_id" uuid NOT NULL,
        "photo_url" varchar(500) NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_order_pickup_photos" PRIMARY KEY ("id"),
        CONSTRAINT "FK_order_pickup_photos_order" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_order_pickup_photos_segment" FOREIGN KEY ("order_vendor_segment_id") REFERENCES "order_vendor_segments"("id") ON DELETE RESTRICT,
        CONSTRAINT "FK_order_pickup_photos_driver" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT,
        CONSTRAINT "chk_order_pickup_photos_url" CHECK ("photo_url" IS NULL OR length("photo_url") > 0)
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
