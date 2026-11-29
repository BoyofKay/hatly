-- =====================================================================================================================================
-- Hatly — remove TEST orders and TEST drivers from production, keep customers (owner request 2026-11-21).
--
-- KEEPS: every customer account and profile (users with role CUSTOMER, their addresses, favourites and carts), all stores, branches,
--        menus, categories, offers (their usage counters are reset), zones, service areas, staff accounts, settings, audit log.
-- REMOVES: every order created at or before :cutoff and everything that only exists because of those orders (items, store segments,
--        status history, deliveries, dispatch attempts/alerts, payments, proofs of delivery, exceptions, notes, ratings, money events,
--        settlement periods/lines/payments, wallet and loyalty movements made BY those orders, notifications/alerts about them);
--        every driver (driver profile, capacity overrides, settlements) — their sign-in accounts are switched off and their phone numbers
--        freed (rows kept as deleted, so nothing that still points at them breaks).
-- RESETS: product sales counters and ratings, branch ratings, offer usage counters (they only counted the test orders).
-- DOES NOT CHANGE: tracked stock quantities (do a stock count in the dashboard after this), wallet / loyalty movements that are NOT tied
--        to an order (e.g. manual adjustments — listed at the end so you can decide), employee loans, uploaded files on disk.
--
-- 2026-11-30 (launch brief §3, owner keep list): optional -v keep='ROLE:last4,…' (ROLE = CUSTOMER | DRIVER | ADMIN | SUPER_ADMIN). Each entry must
--   match EXACTLY ONE active account by role + the last 4 digits of its phone (phone numbers never travel in full). KEPT DRIVERS keep their
--   sign-in, profile and driver record; only their test activity goes (deliveries, shifts, allowances, settlements tied to test orders).
--   Without keep, every driver is removed as before. Customers not on the keep list are REPORTED (needs decision); only with
--   -v remove_unlisted_customers=yes (owner decision 2026-11-30) are they removed the same way as drivers: sign-in off, phone freed,
--   notification registrations and addresses switched off, rows kept as deleted. Refused unless the keep list names at least one customer.
--   Also handles the tables added after 2026-11-21 (shift assignments / reconciliations / allowances, promotion redemptions) and
--   FINGERPRINTS the protected catalog, banners, zones, settings, offers and promotions before and after: any unexpected difference
--   aborts the whole transaction.
--
-- SAFETY
--   * One transaction. DRY RUN by default: it prints what it would do, then ROLLS BACK. Nothing changes unless you pass -v apply=yes.
--   * Refuses to run if ANY order is newer than :cutoff (a real order placed after launch is never deleted by mistake).
--   * Take a backup first (prod.sh backup) and keep it off the server.
--
-- HOW TO RUN (on the production host, in the release's deploy/production folder):
--   1) ./prod.sh backup                                                     (and copy the dump off the server)
--   2) ./reset-test-orders-and-drivers.sh "2026-11-21 23:59:59+02"          DRY RUN: read the BEFORE / AFTER numbers
--   3) ./reset-test-orders-and-drivers.sh "2026-11-21 23:59:59+02" apply    asks you to type DELETE, then commits
--   Tested end to end: apps/backend/test/e2e/147-reset-test-orders-script.e2e-spec.ts
-- =====================================================================================================================================
\set ON_ERROR_STOP on
\if :{?cutoff}
\else
  \echo 'ERROR: pass the cutoff, e.g. -v cutoff=''2026-11-21 23:59:59+02'' (every order up to this moment is treated as a test order).'
  \quit
\endif
\if :{?apply}
\else
  \set apply no
\endif
\if :{?keep}
\else
  \set keep ''
\endif
\if :{?remove_unlisted_customers}
\else
  \set remove_unlisted_customers no
\endif

BEGIN;
SELECT set_config('hatly.reset_cutoff', (:'cutoff')::timestamptz::text, true) AS cutoff_used;

-- ---------------------------------------------------------------------------------------------------------------- guards
DO $$
DECLARE newer int; total int;
BEGIN
  SELECT count(*) INTO total FROM orders;
  SELECT count(*) INTO newer FROM orders WHERE created_at > current_setting('hatly.reset_cutoff')::timestamptz;
  RAISE NOTICE 'Orders in database: %, newer than the cutoff: %', total, newer;
  IF newer > 0 THEN
    RAISE EXCEPTION 'STOP: % order(s) were created after the cutoff. They may be real. Nothing was changed. Check them first.', newer;
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------------- keep list
CREATE TEMP TABLE t_keep_spec ON COMMIT DROP AS
  SELECT upper(split_part(e, ':', 1)) AS role, split_part(e, ':', 2) AS last4
    FROM regexp_split_to_table(replace(:'keep', ' ', ''), ',') AS e WHERE e <> '';
DO $$
DECLARE r record; n int;
BEGIN
  FOR r IN SELECT * FROM t_keep_spec LOOP
    IF r.role NOT IN ('CUSTOMER','DRIVER','ADMIN','SUPER_ADMIN') OR r.last4 !~ '^[0-9]{4}$' THEN
      RAISE EXCEPTION 'STOP: keep entry %:% is not ROLE:last4. Nothing was changed.', r.role, r.last4;
    END IF;
    SELECT count(*) INTO n FROM users u WHERE u.role::text = r.role AND right(u.phone, 4) = r.last4 AND u.deleted_at IS NULL;
    IF n <> 1 THEN
      RAISE EXCEPTION 'STOP: keep entry %:…% matches % active accounts (must be exactly 1). Nothing was changed.', r.role, r.last4, n;
    END IF;
  END LOOP;
END $$;
CREATE TEMP TABLE t_keep ON COMMIT DROP AS
  SELECT u.id AS user_id, u.role::text AS role FROM users u JOIN t_keep_spec k ON u.role::text = k.role AND right(u.phone, 4) = k.last4 WHERE u.deleted_at IS NULL;
\echo '== KEEP LIST (resolved; role + last 4 digits) =='
SELECT k.role, '…' || right(u.phone, 4) AS phone, u.is_active AS active FROM t_keep k JOIN users u ON u.id = k.user_id ORDER BY 1, 2;

-- ---------------------------------------------------------------------------------------------------------------- protected fingerprints
-- Row fingerprints of everything the owner protects. Counter columns this script resets on purpose are excluded.
CREATE FUNCTION pg_temp.fp(tbl text, drop_cols text[] DEFAULT '{}') RETURNS TABLE(n bigint, h text) LANGUAGE plpgsql AS $f$
BEGIN
  IF to_regclass(tbl) IS NULL THEN RETURN QUERY SELECT 0::bigint, 'absent'::text; RETURN; END IF;
  RETURN QUERY EXECUTE format(
    'SELECT count(*), md5(coalesce(string_agg((to_jsonb(x) - %L::text[] - ''updated_at'')::text, ''|'' ORDER BY (to_jsonb(x)->>''id'')), '''')) FROM %I x',
    drop_cols, tbl);
END $f$;
CREATE TEMP TABLE t_protect(tbl text, drop_cols text[]) ON COMMIT DROP;
INSERT INTO t_protect VALUES
  ('vendors','{}'), ('vendor_branches','{rating_count,rating_sum_stars}'), ('vendor_staff','{}'), ('vendor_settlement_terms','{}'),
  ('vendor_branch_closures','{}'), ('vendor_branch_subcategories','{}'),
  ('products','{delivered_quantity_count,delivered_weight_grams_count,rating_count,rating_sum_stars}'), ('product_options','{}'),
  ('product_option_values','{}'), ('product_media','{}'), ('product_categories','{}'), ('catalog_products','{}'),
  ('media_assets','{}'), ('media_variants','{}'), ('home_banners','{}'), ('marketplace_sectors','{}'), ('marketplace_subcategories','{}'),
  ('delivery_zones','{}'), ('service_areas','{}'), ('business_config','{}'), ('hatly_service_pricing_config','{}'),
  ('offers','{consumed_units_count,consumed_discount_minor}'), ('offer_products','{}'), ('offer_categories','{}'),
  ('promotions','{uses_count,discount_given_minor}');
CREATE TEMP TABLE t_fp_before ON COMMIT DROP AS SELECT p.tbl, f.n, f.h FROM t_protect p, LATERAL pg_temp.fp(p.tbl, p.drop_cols) f;
CREATE TEMP TABLE t_keep_users_before ON COMMIT DROP AS
  SELECT md5(coalesce(string_agg((to_jsonb(u) - 'updated_at')::text, '|' ORDER BY u.id), '')) AS h FROM users u WHERE u.id IN (SELECT user_id FROM t_keep);

CREATE TEMP TABLE t_orders ON COMMIT DROP AS SELECT id FROM orders WHERE created_at <= :'cutoff'::timestamptz;
-- Without a keep list every driver goes (behaviour of 2026-11-21); with one, the kept drivers stay.
CREATE TEMP TABLE t_drivers ON COMMIT DROP AS SELECT id, user_id FROM drivers WHERE user_id NOT IN (SELECT user_id FROM t_keep);
CREATE TEMP TABLE t_kept_drivers ON COMMIT DROP AS SELECT id, user_id FROM drivers WHERE user_id IN (SELECT user_id FROM t_keep);
CREATE TEMP TABLE t_segments ON COMMIT DROP AS SELECT id FROM order_vendor_segments WHERE order_id IN (SELECT id FROM t_orders);
CREATE TEMP TABLE t_items ON COMMIT DROP AS SELECT id FROM order_items WHERE order_vendor_segment_id IN (SELECT id FROM t_segments);
CREATE TEMP TABLE t_deliveries ON COMMIT DROP AS SELECT id FROM deliveries WHERE order_id IN (SELECT id FROM t_orders) OR driver_id IN (SELECT id FROM t_drivers);
CREATE TEMP TABLE t_events ON COMMIT DROP AS
  SELECT id FROM financial_events
   WHERE order_id IN (SELECT id FROM t_orders) OR driver_id IN (SELECT id FROM t_drivers) OR delivery_id IN (SELECT id FROM t_deliveries)
      OR order_vendor_segment_id IN (SELECT id FROM t_segments) OR payment_id IN (SELECT id FROM payments WHERE order_id IN (SELECT id FROM t_orders));
CREATE TEMP TABLE t_wallet_tx ON COMMIT DROP AS SELECT id FROM wallet_transactions WHERE order_id IN (SELECT id FROM t_orders);

\echo '== BEFORE =='
SELECT 'orders' AS what, count(*) FROM t_orders
UNION ALL SELECT 'drivers', count(*) FROM t_drivers
UNION ALL SELECT 'customers (kept)', count(*) FROM users WHERE role = 'CUSTOMER' AND deleted_at IS NULL
UNION ALL SELECT 'financial events (to remove)', count(*) FROM t_events
UNION ALL SELECT 'financial events (all)', count(*) FROM financial_events
UNION ALL SELECT 'vendor settlement periods', count(*) FROM vendor_settlement_periods
UNION ALL SELECT 'driver settlement periods', count(*) FROM driver_settlement_periods
UNION ALL SELECT 'wallet movements from orders', count(*) FROM t_wallet_tx
UNION ALL SELECT 'loyalty movements from orders', count(*) FROM loyalty_points_transactions WHERE order_id IN (SELECT id FROM t_orders)
UNION ALL SELECT 'drivers kept (keep list)', count(*) FROM t_kept_drivers
UNION ALL SELECT 'driver shifts (all — test activity)', count(*) FROM driver_shifts
UNION ALL SELECT 'driver allowances (all — test cash)', count(*) FROM driver_allowances
UNION ALL SELECT 'promotion redemptions from orders', count(*) FROM promotion_redemptions WHERE order_id IN (SELECT id FROM t_orders);
\echo '== LEDGER BEFORE (minor units) =='
SELECT 'financial events: receivable' AS ledger, coalesce(sum(amount_minor) FILTER (WHERE direction::text = 'RECEIVABLE'), 0) AS total, count(*) FROM financial_events
UNION ALL SELECT 'financial events: payable', coalesce(sum(amount_minor) FILTER (WHERE direction::text = 'PAYABLE'), 0), count(*) FILTER (WHERE direction::text = 'PAYABLE') FROM financial_events
UNION ALL SELECT 'customer wallets', coalesce(sum(amount_delta_minor), 0), count(*) FROM wallet_transactions;
\echo '== NEEDS DECISION: customers NOT on the keep list (kept by this script; last 4 digits, test orders, joined) =='
SELECT '…' || right(u.phone, 4) AS phone, (SELECT count(*) FROM orders o WHERE o.customer_id = u.id) AS orders, u.created_at::date AS joined
  FROM users u WHERE u.role = 'CUSTOMER' AND u.deleted_at IS NULL AND u.id NOT IN (SELECT user_id FROM t_keep) ORDER BY u.created_at;

-- ---------------------------------------------------------------------------------------------------------------- shifts & promotions (tables added after 2026-11-21)
-- Shifts, their reconciliations and the daily allowances are test activity of every driver (kept drivers start clean, off duty).
DELETE FROM driver_shift_assignments;
DELETE FROM driver_shift_reconciliations;
DELETE FROM driver_allowances;
DELETE FROM driver_shifts;
UPDATE drivers SET is_online = false, is_available = false, accepting_new_orders = true, online_changed_at = now(), rating_count = 0, rating_sum_stars = 0
 WHERE id IN (SELECT id FROM t_kept_drivers);
DELETE FROM promotion_redemptions WHERE order_id IN (SELECT id FROM t_orders);
UPDATE promotions SET uses_count = 0, discount_given_minor = 0 WHERE uses_count <> 0 OR discount_given_minor <> 0;

-- ---------------------------------------------------------------------------------------------------------------- settlements
-- All settlement periods are built only from orders/deliveries; with every order gone they describe nothing.
DELETE FROM settlement_payments;
DELETE FROM vendor_settlement_period_lines;
DELETE FROM vendor_settlement_periods;
DELETE FROM driver_settlement_period_orders;
DELETE FROM driver_settlement_periods;

-- ---------------------------------------------------------------------------------------------------------------- money tied to the orders
DELETE FROM refund_payouts WHERE financial_event_id IN (SELECT id FROM t_events);
UPDATE financial_events SET related_event_id = NULL WHERE related_event_id IN (SELECT id FROM t_events);
DELETE FROM financial_events WHERE id IN (SELECT id FROM t_events);
DELETE FROM wallet_adjustments WHERE wallet_transaction_id IN (SELECT id FROM t_wallet_tx);
DELETE FROM wallet_transactions WHERE id IN (SELECT id FROM t_wallet_tx);
DELETE FROM loyalty_points_transactions WHERE order_id IN (SELECT id FROM t_orders);
DELETE FROM offer_consumptions WHERE order_id IN (SELECT id FROM t_orders);

-- ---------------------------------------------------------------------------------------------------------------- order detail
DELETE FROM product_ratings WHERE order_item_id IN (SELECT id FROM t_items);
DELETE FROM vendor_ratings WHERE order_vendor_segment_id IN (SELECT id FROM t_segments);
DELETE FROM driver_ratings WHERE delivery_id IN (SELECT id FROM t_deliveries) OR driver_id IN (SELECT id FROM t_drivers);
DELETE FROM proof_of_deliveries WHERE order_id IN (SELECT id FROM t_orders) OR driver_id IN (SELECT id FROM t_drivers);
DELETE FROM driver_cash_remainders WHERE order_id IN (SELECT id FROM t_orders) OR driver_id IN (SELECT id FROM t_drivers);
DELETE FROM failed_delivery_resolutions WHERE order_id IN (SELECT id FROM t_orders);
DELETE FROM ad_hoc_purchase_records WHERE order_item_id IN (SELECT id FROM t_items) OR recorded_by_driver_id IN (SELECT id FROM t_drivers);
DELETE FROM order_item_weight_records WHERE order_item_id IN (SELECT id FROM t_items) OR recorded_by_driver_id IN (SELECT id FROM t_drivers);
UPDATE order_items SET removal_exception_id = NULL WHERE id IN (SELECT id FROM t_items) AND removal_exception_id IS NOT NULL;
DELETE FROM order_exception_items WHERE order_item_id IN (SELECT id FROM t_items);
DELETE FROM order_exceptions WHERE order_id IN (SELECT id FROM t_orders); -- its events, items and staff notifications go with it (ON DELETE CASCADE)
DELETE FROM dispatch_attempts WHERE order_id IN (SELECT id FROM t_orders) OR driver_id IN (SELECT id FROM t_drivers);
DELETE FROM dispatch_alerts WHERE order_id IN (SELECT id FROM t_orders); -- ops alerts / push deliveries cascade
DELETE FROM deliveries WHERE id IN (SELECT id FROM t_deliveries);
DELETE FROM payments WHERE order_id IN (SELECT id FROM t_orders);
DELETE FROM order_notes WHERE order_id IN (SELECT id FROM t_orders);
DELETE FROM order_vendor_segment_events WHERE order_id IN (SELECT id FROM t_orders);
DELETE FROM orders WHERE id IN (SELECT id FROM t_orders); -- segments, items, status events, change feed, customer/staff notifications, ops alerts cascade

-- ---------------------------------------------------------------------------------------------------------------- drivers
DELETE FROM driver_capacity_overrides WHERE driver_id IN (SELECT id FROM t_drivers);
DELETE FROM drivers WHERE id IN (SELECT id FROM t_drivers);
DELETE FROM device_tokens WHERE user_id IN (SELECT user_id FROM t_drivers);
UPDATE users SET is_active = false, deleted_at = coalesce(deleted_at, now()), phone = 'del-' || left(replace(id::text, '-', ''), 16), updated_at = now()
 WHERE id IN (SELECT user_id FROM t_drivers) AND role = 'DRIVER';

-- ---------------------------------------------------------------------------------------------------------------- customers NOT on the keep list (owner decision)
\if :remove_unlisted_customers
DO $$
BEGIN
  IF (SELECT count(*) FROM t_keep WHERE role = 'CUSTOMER') = 0 THEN
    RAISE EXCEPTION 'STOP: remove_unlisted_customers needs a keep list that names the customers to keep. Nothing was changed.';
  END IF;
END $$;
CREATE TEMP TABLE t_removed_customers ON COMMIT DROP AS
  SELECT id FROM users WHERE role = 'CUSTOMER' AND deleted_at IS NULL AND id NOT IN (SELECT user_id FROM t_keep);
\echo '== REMOVING customers not on the keep list (last 4 digits) =='
SELECT '…' || right(phone, 4) AS phone FROM users WHERE id IN (SELECT id FROM t_removed_customers) ORDER BY 1;
DELETE FROM device_tokens WHERE user_id IN (SELECT id FROM t_removed_customers);
UPDATE addresses SET is_active = false, is_default = false, updated_at = now() WHERE customer_id IN (SELECT id FROM t_removed_customers);
UPDATE users SET is_active = false, deleted_at = coalesce(deleted_at, now()), phone = 'del-' || left(replace(id::text, '-', ''), 16), updated_at = now()
 WHERE id IN (SELECT id FROM t_removed_customers);
\endif

-- ---------------------------------------------------------------------------------------------------------------- counters that only counted test orders
UPDATE products SET delivered_quantity_count = 0, delivered_weight_grams_count = 0, rating_count = 0, rating_sum_stars = 0
 WHERE delivered_quantity_count <> 0 OR delivered_weight_grams_count <> 0 OR rating_count <> 0 OR rating_sum_stars <> 0;
UPDATE vendor_branches SET rating_count = 0, rating_sum_stars = 0 WHERE rating_count <> 0 OR rating_sum_stars <> 0;
UPDATE offers SET consumed_units_count = 0, consumed_discount_minor = 0 WHERE consumed_units_count <> 0 OR consumed_discount_minor <> 0;

\echo '== AFTER =='
SELECT 'orders' AS what, count(*) FROM orders
UNION ALL SELECT 'drivers', count(*) FROM drivers
UNION ALL SELECT 'customers (kept)', count(*) FROM users WHERE role = 'CUSTOMER' AND deleted_at IS NULL
UNION ALL SELECT 'stores (kept)', count(*) FROM vendors WHERE deleted_at IS NULL
UNION ALL SELECT 'products (kept)', count(*) FROM products WHERE deleted_at IS NULL
UNION ALL SELECT 'financial events left (not order/driver related)', count(*) FROM financial_events
UNION ALL SELECT 'wallet movements left (not from orders — decide yourself)', count(*) FROM wallet_transactions
UNION ALL SELECT 'loyalty movements left (not from orders — decide yourself)', count(*) FROM loyalty_points_transactions
UNION ALL SELECT 'employee loans (kept)', count(*) FROM employee_loans;

\echo '== LEDGER AFTER (minor units) =='
SELECT 'financial events: receivable' AS ledger, coalesce(sum(amount_minor) FILTER (WHERE direction::text = 'RECEIVABLE'), 0) AS total, count(*) FROM financial_events
UNION ALL SELECT 'financial events: payable', coalesce(sum(amount_minor) FILTER (WHERE direction::text = 'PAYABLE'), 0), count(*) FILTER (WHERE direction::text = 'PAYABLE') FROM financial_events
UNION ALL SELECT 'customer wallets', coalesce(sum(amount_delta_minor), 0), count(*) FROM wallet_transactions;
\echo '== PROTECTED RECORDS (rows; unchanged = fingerprint equal) =='
SELECT b.tbl, b.n AS rows, (b.h = a.h) AS unchanged FROM t_fp_before b JOIN LATERAL (SELECT f.h FROM t_protect p, LATERAL pg_temp.fp(p.tbl, p.drop_cols) f WHERE p.tbl = b.tbl) a ON true ORDER BY 1;
DO $$
DECLARE bad text; ku text;
BEGIN
  SELECT string_agg(b.tbl, ', ') INTO bad FROM t_fp_before b, t_protect p, LATERAL pg_temp.fp(p.tbl, p.drop_cols) f WHERE p.tbl = b.tbl AND f.h <> b.h;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'STOP: protected records changed (%). Everything was rolled back.', bad; END IF;
  SELECT md5(coalesce(string_agg((to_jsonb(u) - 'updated_at')::text, '|' ORDER BY u.id), '')) INTO ku FROM users u WHERE u.id IN (SELECT user_id FROM t_keep);
  IF ku <> (SELECT h FROM t_keep_users_before) THEN RAISE EXCEPTION 'STOP: a kept account changed. Everything was rolled back.'; END IF;
END $$;
\echo 'Protected records and kept accounts: unchanged.'

\if :apply
  \echo '== APPLYING: COMMIT =='
  COMMIT;
\else
  \echo '== DRY RUN ONLY: ROLLBACK (nothing changed). Re-run with -v apply=yes to apply. =='
  ROLLBACK;
\endif
