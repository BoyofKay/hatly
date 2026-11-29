-- =====================================================================================================================================
-- QA isolation (launch brief 2026-11-30 §3.2). Runs on the QA (staging) database right after a copy of Production is restored into it.
-- Purpose: QA can never reach a real person, phone, browser or store, while the owner's test accounts, the catalog, media, zones,
-- settings and the order history stay as they were for UAT.
--   * every phone / browser push registration and every pending outgoing message is deleted (QA has no SMS / push keys either);
--   * open password-reset requests are dropped;
--   * real store and staff accounts (VENDOR, VENDOR_MANAGER, ADMIN) get neutral QA names and unusable placeholder phones;
--     the SUPER_ADMIN and the owner's test customers / drivers are left as they are (they are test accounts by the owner's keep list);
--   * phone numbers kept on account-deletion requests are masked.
-- One transaction; prints the counts. Never run against Production (remote-ops qa-refresh runs it only in hatly-staging-postgres-1).
-- =====================================================================================================================================
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() !~ 'staging' THEN RAISE EXCEPTION 'STOP: qa-isolate.sql runs only on the QA (staging) database, not on %', current_database(); END IF;
END $$;
\echo '== QA isolation: before =='
SELECT 'device tokens' AS what, count(*) FROM device_tokens
UNION ALL SELECT 'browser push subscriptions', count(*) FROM admin_push_subscriptions
UNION ALL SELECT 'pending outgoing messages', count(*) FROM notification_outbox
UNION ALL SELECT 'store / staff accounts to mask', count(*) FROM users WHERE role IN ('VENDOR','VENDOR_MANAGER','ADMIN') AND deleted_at IS NULL;

DELETE FROM device_tokens;
DELETE FROM admin_push_deliveries;
DELETE FROM admin_push_subscriptions;
DELETE FROM notification_outbox;
DELETE FROM password_reset_requests;
WITH s AS (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM users WHERE role IN ('VENDOR','VENDOR_MANAGER','ADMIN') AND deleted_at IS NULL)
UPDATE users u SET phone = '+2000000' || lpad(s.n::text, 5, '0'),
                   full_name = 'QA ' || initcap(replace(lower(u.role::text), '_', ' ')) || ' ' || s.n,
                   email = NULL, updated_at = now()
  FROM s WHERE u.id = s.id;
UPDATE account_deletion_requests SET phone = 'masked' WHERE phone IS NOT NULL AND phone <> 'masked';

\echo '== QA isolation: after =='
SELECT 'device tokens' AS what, count(*) FROM device_tokens
UNION ALL SELECT 'browser push subscriptions', count(*) FROM admin_push_subscriptions
UNION ALL SELECT 'pending outgoing messages', count(*) FROM notification_outbox
UNION ALL SELECT 'real-looking store / staff phones left', count(*) FROM users WHERE role IN ('VENDOR','VENDOR_MANAGER','ADMIN') AND deleted_at IS NULL AND phone NOT LIKE '+2000000%';
COMMIT;
