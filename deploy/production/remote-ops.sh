#!/usr/bin/env bash
# Runs ON THE PRODUCTION HOST (sent over SSH by .github/workflows/production-ops.yml). One action per run; prints no secret values.
#   remote-ops.sh status
#   remote-ops.sh deploy <release-id>            (the bundle must already be in /opt/hatly-prod/incoming/<release-id>.tar.gz + .sha256)
#   remote-ops.sh rollback <release-id>          (switch back to a release already on disk; never reverts migrations)
#   remote-ops.sh reset-dry-run "<cutoff>"       (test-data reset: prints what would be removed, changes nothing)
#   remote-ops.sh reset-apply "<cutoff>"         (test-data reset: really deletes; a fresh backup is taken first)
#   remote-ops.sh disk-report                    (read-only: where the disk space goes)
#   remote-ops.sh edge-move | edge-rollback        (ports 80/443 to the standalone hatly-edge project; automatic switch-back)
#   remote-ops.sh rehearsal "<cutoff>" <KEEP>   (cleanup rehearsal on a disposable restore in the STAGING database server; production only read)
#   remote-ops.sh qa-refresh <release-id>          (QA = former Sales staging: rebuild from this source + isolated copy of Production)
#   remote-ops.sh qa-update <release-id>           (QA: new app version only — QA's own data is KEPT; owner decision 2026-12-09)
#   remote-ops.sh menus "<words>"                (read-only: stores, and the full menus of stores whose name has one of the words)
#   remote-ops.sh inspect                        (read-only: launch inventory — host, containers, routes, databases, backups; no secrets)
#   remote-ops.sh push-check | push-on | push-off  (phone push via Firebase: validate the key Google-side / switch on / switch off)
#   remote-ops.sh app-status "<qa|prod> <android|ios> <ACTIVE|MAINTENANCE|MIGRATION_RECOMMENDED|MIGRATION_REQUIRED|REVOKED>"
#   remote-ops.sh voucher-check "<qa|prod> [last4]"  (READ-ONLY: live vouchers' settings, holders, credit used; one customer's credit and orders)
#   remote-ops.sh users-report "<qa|prod> [days]"    (READ-ONLY, owner 2026-12-26: signed-up customers, and app visits signed in vs browsing as a guest; counts only)
#   remote-ops.sh events-report "<qa|prod> [days]"   (READ-ONLY: customer app journey events — totals, builds, event names, detail keys, screens; counts only)
#   remote-ops.sh broadcast-resend "<qa|prod> <first 8 of broadcast id> [apply]"  (customers a broadcast skipped on the daily cap get it again; without apply: counts only, owner 2026-12-25)
#   remote-ops.sh push-report "<qa|prod> [last4]"  (READ-ONLY: why a push did or did not reach phones; counts and error codes only, 2026-12-22)
#   remote-ops.sh super-admin "<qa|prod> show" | "<qa|prod> promote <last4>" | "<qa|prod> demote <last4>"  (second super admin, owner 2026-12-12)
#                 | "<qa|prod> <android|ios> min <build|off>" | "<qa|prod> <android|ios> replace <store id|off>"
#                 | "<qa|prod> android latest <build|off>" (update prompt of Android apps up to build 51) | "<qa|prod> show"
#                                                (customer app switches — owner decision 2026-12-11: run by the agent on the owner's request only)
#   remote-ops.sh cleanup                        (removes old releases/images/build cache; keeps the 3 newest releases + live)
# Same order and guards as docs/launch/RELEASE_ADMIN_VENDOR_MAINTENANCE_RUNBOOK.md: verify → build → env-check → plan → backup + restore drill →
# guarded migrate (only when the plan shows pending migrations; prod.sh migrate takes its own backup again) → switch → status → health.
set -euo pipefail
PD=/opt/hatly-prod
SUDO=""; docker info >/dev/null 2>&1 || SUDO="sudo -n"
action="${1:?action}"; arg="${2:-}"
step() { printf '\n==== %s  (%s UTC)\n' "$1" "$(date -u +%H:%M:%S)"; }
is_release() { [[ "$1" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}$ ]]; }
current() { cat "$PD/RELEASE"; }

case "$action" in
  status)
    step "current release"; current
    step "status"; "$PD/current/deploy/production/prod.sh" status
    step "migrations"; "$PD/current/deploy/production/prod.sh" plan | tail -5
    step "releases on disk"; ls -1t "$PD/releases" | head -5
    step "disk"; df -h "$PD" | tail -1
    step "Google Routes readiness (read-only; no key printed)"
    src="$PD/current/apps/backend/src/modules/location/providers/google-maps.provider.ts"
    if [ -f "$src" ] && grep -q 'routes.googleapis.com/directions/v2:computeRoutes' "$src"; then
      echo "deployed Maps backend: Routes API computeRoutes"
    else
      echo "deployed Maps backend: legacy/unknown — DO NOT enable Maps until a Routes-capable release is deployed"
    fi
    mode="$($SUDO sed -n 's/^MAPS_PROVIDER=//p' "$PD/.env.production" | tail -1)"
    echo "MAPS_PROVIDER=${mode:-unset}"
    # Load test 2026-12-08: the backend runs BACKEND_WORKERS copies (primary + copies = processes); memory against the 2.5 GB cap.
    echo "backend API processes (1 supervisor + copies): $($SUDO docker top hatly-prod-backend-1 -o pid,args 2>/dev/null | grep -c 'dist/src/main.js' || true)"
    echo "backend: $($SUDO docker logs hatly-prod-backend-1 2>&1 | grep -o 'Running [0-9]* API copies' | tail -1 || true)"
    $SUDO docker stats --no-stream --format 'memory {{.Name}}: {{.MemUsage}} (cpu {{.CPUPerc}})' hatly-prod-backend-1 hatly-prod-postgres-1 2>/dev/null || true
    step "backend public outbound IPv4 (read-only)"
    public_ipv4="$($SUDO docker exec hatly-prod-backend-1 node -e '
      fetch("https://api4.ipify.org", {signal: AbortSignal.timeout(8000)})
        .then(r => {if (!r.ok) throw new Error("HTTP " + r.status); return r.text()})
        .then(s => process.stdout.write(s.trim()))
        .catch(() => process.exit(1));
    ' 2>/dev/null || true)"
    if [[ "$public_ipv4" =~ ^[0-9]{1,3}([.][0-9]{1,3}){3}$ ]]; then
      echo "backend egress IPv4: $public_ipv4 (must match Google key IP restriction)"
    else
      echo "backend egress IPv4: unavailable"
    fi
    ;;

  deploy)
    REL="$arg"; is_release "$REL" || { echo "bad release id"; exit 2; }
    OLD="$(current)"; echo "current release (rollback target): $OLD"
    [ "$REL" != "$OLD" ] || { echo "already live"; exit 0; }
    [ ! -e "$PD/releases/$REL" ] || { echo "release folder already exists — refusing to overwrite"; exit 2; }
    step "1. verify + extract"
    cd "$PD"
    echo "$(cut -d' ' -f1 "incoming/$REL.tar.gz.sha256")  incoming/$REL.tar.gz" | sha256sum -c -
    mkdir -m 700 "releases/$REL.partial" && tar -xzf "incoming/$REL.tar.gz" -C "releases/$REL.partial" && mv -T "releases/$REL.partial" "releases/$REL"
    chmod 755 "releases/$REL/deploy/production/"*.sh
    NEW="$PD/releases/$REL/deploy/production/prod.sh"
    step "2. build images (the live release keeps serving)"; PROD_RELEASE="$REL" "$NEW" build
    step "3. env check with the new image"; PROD_RELEASE="$REL" "$NEW" env-check
    step "4. migration plan"; plan="$(PROD_RELEASE="$REL" "$NEW" plan)"; echo "$plan" | tail -8
    pending="$(echo "$plan" | grep -c '\[ \]' || true)"; echo "pending migrations: $pending"
    step "5. backup + restore drill"
    PROD_RELEASE="$REL" "$NEW" backup
    dump="$(ls -1t "$PD"/backups/hatly-prod-2*.dump | head -1)"; echo "newest dump: $(basename "$dump")"
    HATLY_COMPOSE_FILE="$PD/releases/$REL/deploy/production/docker-compose.production.yml" HATLY_COMPOSE_PROJECT=hatly-prod \
      HATLY_ENV_FILE="$PD/.env.production" PROD_RELEASE="$REL" bash "$PD/releases/$REL/deploy/production/restore-drill.sh" "$dump"
    if [ "$pending" != 0 ]; then
      step "6. migrate (guarded; additive migrations — the old release stays compatible while it runs)"
      PROD_RELEASE="$REL" CONFIRM_MIGRATE=hatly_prod "$NEW" migrate
    else
      step "6. no migrations to run"
    fi
    step "7. switch release + start the new apps"
    echo "$REL" > "$PD/RELEASE.tmp" && mv "$PD/RELEASE.tmp" "$PD/RELEASE"
    ln -sfn "releases/$REL" "$PD/current"
    "$PD/current/deploy/production/prod.sh" apps
    step "8. health"
    for i in $(seq 1 30); do
      if $SUDO docker exec hatly-prod-backend-1 curl -fsS -m 5 http://127.0.0.1:3000/api/v1/health/ready >/dev/null 2>&1; then break; fi; sleep 5
    done
    # The dashboard starts after the backend; give it up to a minute so the status below reflects it.
    for i in $(seq 1 12); do
      [ "$($SUDO docker inspect -f '{{.State.Health.Status}}' hatly-prod-dashboard-1 2>/dev/null)" = healthy ] && break; sleep 5
    done
    "$PD/current/deploy/production/prod.sh" status
    $SUDO docker exec hatly-prod-backend-1 curl -fsS -m 5 http://127.0.0.1:3000/api/v1/health/ready >/dev/null 2>&1 || {
      echo "BACKEND NOT HEALTHY — rolling back to $OLD (migrations stay applied; they are additive)"
      echo "$OLD" > "$PD/RELEASE"; ln -sfn "releases/$OLD" "$PD/current"; "$PD/current/deploy/production/prod.sh" apps; exit 1; }
    step "9. recent backend errors"; $SUDO docker logs --since 3m hatly-prod-backend-1 2>&1 | grep -c '"level":"error"\|ERROR' || true
    step "10. tidy disk (keeps the 3 newest releases + their images; build cache capped at 5 GB)"
    for r in $(ls -1t "$PD/releases" | grep -v '\.partial$' | tail -n +4); do
      [ "$r" = "$REL" ] || [ "$r" = "$OLD" ] && continue
      $SUDO rm -rf "$PD/releases/$r" "$PD/incoming/$r.tar.gz" "$PD/incoming/$r.tar.gz.sha256"
      $SUDO docker image rm "hatly-prod-backend:$r" "hatly-prod-dashboard:$r" >/dev/null 2>&1 || true
    done
    $SUDO docker builder prune -f --keep-storage 5gb >/dev/null 2>&1 || true
    df -h / | tail -1
    echo "DEPLOYED $REL (previous: $OLD — rollback: request ACTION=rollback RELEASE=$OLD)"
    ;;

  rollback)
    REL="$arg"; is_release "$REL" || { echo "bad release id"; exit 2; }
    [ -d "$PD/releases/$REL" ] || { echo "release $REL is not on disk"; exit 2; }
    OLD="$(current)"; step "switch $OLD -> $REL (database untouched)"
    echo "$REL" > "$PD/RELEASE"; ln -sfn "releases/$REL" "$PD/current"; "$PD/current/deploy/production/prod.sh" apps
    sleep 20; "$PD/current/deploy/production/prod.sh" status
    ;;

  reset-dry-run|reset-apply)
    CUTOFF="$arg"; KEEP="${3:-}"; REMOVE="${4:-no}"
    [[ "$CUTOFF" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}(:[0-9]{2})?(\+|-)[0-9]{2}$ ]] || { echo "cutoff must look like 2026-11-21 23:59:59+02"; exit 2; }
    [[ -z "$KEEP" || "$KEEP" =~ ^[A-Z_]+:[0-9]{4}(,[A-Z_]+:[0-9]{4})*$ ]] || { echo "KEEP must be ROLE:last4,ROLE:last4,…"; exit 2; }
    [[ "$REMOVE" =~ ^(yes|no)$ ]] || { echo "REMOVE_UNLISTED_CUSTOMERS must be yes or no"; exit 2; }
    # 2026-11-30: the reviewed script uploaded with this request (rehearsed on a disposable restore) — not the older copy in the release.
    SQL="$PD/incoming/reset-test-orders-and-drivers.sql"
    [ -s "$SQL" ] || SQL="$PD/current/deploy/production/reset-test-orders-and-drivers.sql"
    [ -f "$SQL" ] || { echo "no reset script available"; exit 2; }
    echo "script: $SQL ($(sha256sum "$SQL" | cut -c1-16)…)"
    APPLY=no
    if [ "$action" = reset-apply ]; then APPLY=yes; step "backup first"; "$PD/current/deploy/production/prod.sh" backup; fi
    step "test-data reset ($([ $APPLY = yes ] && echo APPLY || echo DRY RUN)), cutoff $CUTOFF, keep list by role + last 4 digits, remove unlisted customers: $REMOVE"
    $SUDO docker exec -i hatly-prod-postgres-1 sh -c "psql -X -q -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v cutoff=\"'$CUTOFF'\" -v keep='$KEEP' -v remove_unlisted_customers=$REMOVE -v apply=$APPLY -f -" < "$SQL"
    [ "$APPLY" = yes ] && rm -f "$PD/incoming/reset-test-orders-and-drivers.sql"
    step "after: API health"; curl -s -m 10 -o /dev/null -w 'api ready %{http_code}\n' https://api.hatly.dev/api/v1/health/ready || true
    ;;
  recompress-dry-run|recompress-apply)
    if [ "$action" = recompress-apply ]; then step "backup first"; "$PD/current/deploy/production/prod.sh" backup; fi
    step "recompress stored photos ($([ "$action" = recompress-apply ] && echo APPLY || echo DRY RUN))"
    "$PD/current/deploy/production/prod.sh" recompress-uploads $([ "$action" = recompress-apply ] && echo --apply)
    ;;

  disk-report)
    step "filesystem"; df -h / | tail -1
    step "docker (images / containers / volumes / build cache)"; $SUDO docker system df
    step "hatly folders"; $SUDO du -sh "$PD/releases" "$PD/incoming" "$PD/backups" 2>/dev/null
    step "releases on disk"; ls -1 "$PD/releases" | wc -l
    step "largest top-level folders"; $SUDO du -xh --max-depth=1 / 2>/dev/null | sort -rh | head -12
    step "logs"; $SUDO du -sh /var/log /var/lib/docker/containers 2>/dev/null
    ;;

  cleanup)
    # Safe: never touches the database volume, uploads, or the live/previous release. Keeps the 3 newest releases and their images.
    step "before"; df -h / | tail -1
    keep="$(ls -1t "$PD/releases" | grep -v '\.partial$' | head -3; current)"
    for r in $(ls -1 "$PD/releases"); do
      echo "$keep" | grep -qx "$r" && continue
      echo "removing release $r"; $SUDO rm -rf "$PD/releases/$r" "$PD/incoming/$r.tar.gz" "$PD/incoming/$r.tar.gz.sha256"
      $SUDO docker image rm "hatly-prod-backend:$r" "hatly-prod-dashboard:$r" >/dev/null 2>&1 || true
    done
    step "docker build cache"; $SUDO docker builder prune -af 2>&1 | tail -1
    step "unused images (not used by any container, older than 1 day)"; $SUDO docker image prune -af --filter "until=24h" 2>&1 | tail -1
    step "old journal logs (keep 200 MB)"; $SUDO journalctl --vacuum-size=200M 2>&1 | tail -1 || true
    step "after"; df -h / | tail -1
    "$PD/current/deploy/production/prod.sh" status
    ;;

  app-status)
    # Owner decision 2026-12-11 (PD-033, IOS_RELEASE_TRACK.md §C): the customer app switches are NOT in the admin panel. The owner asks
    # the engineering agent, who runs this. Production needs the owner's explicit request each time. A switched-off app still finishes
    # orders already placed (Option A); nothing else in Production changes, no restart (the servers re-read it within 30 seconds).
    read -r env plat what val extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1; BE=hatly-prod-backend-1 ;;
      qa)   PG=hatly-staging-postgres-1; BE=hatly-staging-backend-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    bc() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    show() {
      bc -c "SELECT key, value, updated_at FROM business_config WHERE key IN ('CUSTOMER_ANDROID_APP_STATUS','CUSTOMER_IOS_APP_STATUS','CUSTOMER_ANDROID_MIN_BUILD','CUSTOMER_IOS_MIN_BUILD','CUSTOMER_IOS_REPLACEMENT_URL','CUSTOMER_APP_LATEST_BUILD','CUSTOMER_APP_UPDATE_URL','CUSTOMER_APP_NOTICE_EN','CUSTOMER_APP_NOTICE_AR') ORDER BY key" </dev/null
    }
    if [ "$plat" = show ]; then step "customer app switches ($env)"; show; exit 0; fi
    case "$plat" in android) P=ANDROID ;; ios) P=IOS ;; *) echo "second word must be android or ios"; exit 2 ;; esac
    key=""; json=""
    case "$what" in
      ACTIVE) key="CUSTOMER_${P}_APP_STATUS"; json="" ;;
      MAINTENANCE|MIGRATION_RECOMMENDED|MIGRATION_REQUIRED|REVOKED) key="CUSTOMER_${P}_APP_STATUS"; json="\"$what\"" ;;
      min)
        key="CUSTOMER_${P}_MIN_BUILD"
        if [ "$val" = off ]; then json=""; elif [[ "$val" =~ ^[1-9][0-9]{0,8}$ ]]; then json="$val"; else echo "min needs a build number or off"; exit 2; fi ;;
      latest)
        # Only Android apps up to build 51 read this (newer apps ask the phone's store).
        [ "$plat" = android ] || { echo "latest is for android only (older Android apps)"; exit 2; }
        key=CUSTOMER_APP_LATEST_BUILD
        if [ "$val" = off ]; then json=""; elif [[ "$val" =~ ^[1-9][0-9]{0,8}$ ]]; then json="$val"; else echo "latest needs a build number or off"; exit 2; fi ;;
      replace)
        if [ "$plat" = ios ]; then
          key=CUSTOMER_IOS_REPLACEMENT_URL
          if [ "$val" = off ]; then json=""; elif [[ "$val" =~ ^[0-9]{6,12}$ ]]; then json="\"https://apps.apple.com/app/id$val\""; else echo "iPhone replace needs the App Store number (id…) or off"; exit 2; fi
        else
          # Android has no own replacement key: the update link doubles as it (business-config.service.ts).
          key=CUSTOMER_APP_UPDATE_URL
          if [ "$val" = off ]; then json=""; elif [[ "$val" =~ ^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$ ]]; then json="\"https://play.google.com/store/apps/details?id=$val\""; else echo "Android replace needs the Play package name or off"; exit 2; fi
        fi ;;
      *) echo "third word must be ACTIVE, MAINTENANCE, MIGRATION_RECOMMENDED, MIGRATION_REQUIRED, REVOKED, min, replace or latest"; exit 2 ;;
    esac
    case "$what" in min|replace|latest) ;; *) [ -z "${val:-}" ] || { echo "too many words"; exit 2; } ;; esac
    step "before ($env) — kept in this log so it can be put back"; show
    step "change: $key -> ${json:-cleared}"
    if [ -z "$json" ]; then
      bc -v k="$key" <<'SQL'
DELETE FROM business_config WHERE key = :'k';
SQL
    else
      bc -v k="$key" -v v="$json" <<'SQL'
INSERT INTO business_config (key, value, description) VALUES (:'k', (:'v')::jsonb, 'set by ACTION=app-status')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, description = EXCLUDED.description, updated_by_user_id = NULL, updated_at = now();
SQL
    fi
    step "after"; show
    step "what the $plat app is told now (after the 30-second server cache)"
    sleep 32
    $SUDO docker exec "$BE" curl -fsS -m 5 "http://127.0.0.1:3000/api/v1/app-updates/customer?platform=$plat&build=1000000" || echo "status call failed"
    echo
    $SUDO docker exec "$BE" curl -fsS -m 5 -o /dev/null -w 'health %{http_code}\n' http://127.0.0.1:3000/api/v1/health/ready || true
    ;;
  users-report)
    # READ-ONLY (owner 2026-12-26): how many customers signed up, and how many app visits browse without signing in. Counts only.
    # Guests have no account, so they are counted in visits (one app session each), not in people. Only app builds that send
    # journey events (Android 1.26+, iPhone 1.29+) are seen in visits.
    read -r env days extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    days="${days:-7}"
    [[ "$days" =~ ^[0-9]{1,2}$ ]] && [ "$days" -ge 1 ] && [ "$days" -le 30 ] || { echo "second word, if given, must be 1 to 30 days"; exit 2; }
    q() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    C="u.role = 'CUSTOMER' AND u.deleted_at IS NULL AND NOT u.is_system_account"
    step "signed-up customers ($env)"
    q -c "SELECT count(*) AS all_customers, count(*) FILTER (WHERE u.is_phone_verified) AS phone_verified, count(*) FILTER (WHERE NOT u.is_active) AS blocked,
                 count(*) FILTER (WHERE u.created_at > now() - interval '1 day') AS new_24h, count(*) FILTER (WHERE u.created_at > now() - interval '7 days') AS new_7d,
                 count(*) FILTER (WHERE u.created_at > now() - interval '30 days') AS new_30d,
                 count(*) FILTER (WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = u.id)) AS ordered_at_least_once
            FROM users u WHERE $C" </dev/null
    step "signed-up customers by month"
    q -c "SELECT to_char(date_trunc('month', u.created_at), 'YYYY-MM') AS month, count(*) AS signed_up FROM users u WHERE $C GROUP BY 1 ORDER BY 1" </dev/null
    step "app visits, last $days days: signed in vs browsing as a guest"
    q -c "WITH s AS (SELECT e.session_id, bool_or(e.customer_id IS NOT NULL) AS signed_in, min(e.occurred_at) AS at
                       FROM app_events e WHERE e.occurred_at > now() - interval '$days days' GROUP BY 1)
          SELECT count(*) AS visits, count(*) FILTER (WHERE signed_in) AS signed_in_visits, count(*) FILTER (WHERE NOT signed_in) AS guest_visits,
                 (SELECT count(DISTINCT e.customer_id) FROM app_events e WHERE e.occurred_at > now() - interval '$days days') AS signed_in_customers
            FROM s" </dev/null
    step "per day: visits signed in vs guest, and new sign-ups"
    q -c "WITH s AS (SELECT e.session_id, bool_or(e.customer_id IS NOT NULL) AS signed_in, (min(e.occurred_at) AT TIME ZONE 'Africa/Cairo')::date AS day
                       FROM app_events e WHERE e.occurred_at > now() - interval '$days days' GROUP BY 1),
               v AS (SELECT day, count(*) FILTER (WHERE signed_in) AS signed_in_visits, count(*) FILTER (WHERE NOT signed_in) AS guest_visits FROM s GROUP BY 1),
               n AS (SELECT (u.created_at AT TIME ZONE 'Africa/Cairo')::date AS day, count(*) AS new_signups FROM users u
                      WHERE $C AND u.created_at > now() - interval '$days days' GROUP BY 1)
          SELECT coalesce(v.day, n.day) AS day, coalesce(v.signed_in_visits, 0) AS signed_in_visits, coalesce(v.guest_visits, 0) AS guest_visits,
                 coalesce(n.new_signups, 0) AS new_signups
            FROM v FULL JOIN n ON n.day = v.day ORDER BY 1" </dev/null
    ;;
  events-report)
    # READ-ONLY (owner 2026-12-23, PD-055): are the customer app's journey events arriving, from which builds, and with only the allowed
    # details? Counts only — no customer, session or order ids leave the server. Default window 7 days (1–30).
    read -r env days extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    days="${days:-7}"
    [[ "$days" =~ ^[0-9]{1,2}$ ]] && [ "$days" -ge 1 ] && [ "$days" -le 30 ] || { echo "second word, if given, must be 1 to 30 days"; exit 2; }
    ev() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    W="e.occurred_at > now() - interval '$days days'"
    step "totals, last $days days ($env)"
    ev -c "SELECT count(*) AS events, count(DISTINCT e.session_id) AS visits, count(DISTINCT e.customer_id) AS signed_in_customers,
                  count(*) FILTER (WHERE e.customer_id IS NULL) AS guest_events, min(e.occurred_at)::timestamp(0) AS first_event, max(e.occurred_at)::timestamp(0) AS last_event,
                  max(e.received_at)::timestamp(0) AS last_received, (SELECT count(*) FROM app_events) AS rows_in_table,
                  pg_size_pretty(pg_total_relation_size('app_events')) AS table_size
             FROM app_events e WHERE $W" </dev/null
    step "by app build"
    ev -c "SELECT coalesce(e.app, '(none)') AS app, count(*) AS events, count(DISTINCT e.session_id) AS visits, max(e.occurred_at)::timestamp(0) AS last_event
             FROM app_events e WHERE $W GROUP BY 1 ORDER BY 2 DESC" </dev/null
    step "by event"
    ev -c "SELECT e.name, count(*) AS events, count(DISTINCT e.session_id) AS visits, count(*) FILTER (WHERE e.props IS NOT NULL) AS with_details,
                  count(*) FILTER (WHERE e.screen IS NOT NULL) AS with_screen
             FROM app_events e WHERE $W GROUP BY 1 ORDER BY 2 DESC" </dev/null
    step "detail keys stored (only ids, whole numbers and short codes are allowed)"
    ev -c "SELECT e.name, k.key, jsonb_typeof(e.props -> k.key) AS kind, count(*) AS n
             FROM app_events e, jsonb_object_keys(e.props) AS k(key) WHERE $W AND e.props IS NOT NULL GROUP BY 1, 2, 3 ORDER BY 1, 2" </dev/null
    step "codes seen (app_open source, order payment method)"
    ev -c "SELECT e.name, e.props ->> 'source' AS source, e.props ->> 'method' AS method, count(*) AS n
             FROM app_events e WHERE $W AND (e.props ? 'source' OR e.props ? 'method') GROUP BY 1, 2, 3 ORDER BY 4 DESC" </dev/null
    step "screens (route patterns)"
    ev -c "SELECT e.screen, count(*) AS views, count(DISTINCT e.session_id) AS visits FROM app_events e
            WHERE $W AND e.name = 'screen_view' GROUP BY 1 ORDER BY 3 DESC LIMIT 40" </dev/null
    step "orders placed in the app vs order_placed events, by app build (should match for builds that send events)"
    ev -c "SELECT coalesce(o.client_app, '(none)') AS client_app, count(*) AS orders,
                  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM app_events e WHERE e.name = 'order_placed' AND e.props ->> 'orderId' = o.id::text)) AS with_event
             FROM orders o WHERE o.created_at > now() - interval '$days days' AND o.external_kind IS NULL GROUP BY 1 ORDER BY 2 DESC" </dev/null
    ;;
  voucher-check)
    # READ-ONLY (owner 2026-12-22, "the voucher does not work at checkout"): the live voucher deals' rules, who holds them (verified or
    # not), credit spent, and with [last4] the one customer's verification, credit vouchers and last orders (amounts only; no names).
    read -r env last4 extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    [ -z "${last4:-}" ] || [[ "$last4" =~ ^[0-9]{4}$ ]] || { echo "second word, if given, must be the last 4 digits of a phone"; exit 2; }
    vc() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off -x "$@"' sh "$@"; }
    step "voucher deals running or recent ($env)"
    vc -c "SELECT left(p.id::text, 8) AS id, p.name, p.kind, p.benefit, p.target, p.discount_type, p.discount_value, p.max_discount_minor, p.min_subtotal_minor,
                  p.max_order_share_percent, p.budget_cap_minor, p.scope_type, coalesce(array_length(p.scope_ids, 1), 0) AS scope_count,
                  p.applies_hatly_service, p.applies_wasally_service, coalesce(array_length(p.zone_ids, 1), 0) AS zones, coalesce(array_length(p.zone_keys, 1), 0) AS whole_zones,
                  p.new_customers_only, p.max_delivered_orders, p.stackable, p.auto_issue, p.announce, p.max_codes, p.voucher_valid_days, p.is_active,
                  p.starts_at::timestamp(0) AS starts, p.ends_at::timestamp(0) AS ends, p.uses_count,
                  (SELECT count(*) FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id IS NOT NULL) AS holders,
                  (SELECT count(*) FROM promotion_codes c JOIN users u ON u.id = c.assigned_customer_id WHERE c.promotion_id = p.id
                     AND (u.is_phone_verified OR u.promo_verified_at IS NOT NULL)) AS holders_verified,
                  (SELECT count(*) FROM promotion_codes c WHERE c.promotion_id = p.id AND c.assigned_customer_id IS NOT NULL AND (c.expires_at IS NULL OR c.expires_at <= now())) AS holders_expired_or_no_expiry,
                  (SELECT -coalesce(sum(e.amount_delta_minor), 0) FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id WHERE c.promotion_id = p.id) AS credit_spent_minor,
                  (SELECT count(DISTINCT e.order_id) FROM hatly_credit_entries e JOIN promotion_codes c ON c.id = e.promotion_code_id WHERE c.promotion_id = p.id) AS orders_with_credit
             FROM promotions p WHERE p.kind = 'VOUCHER' AND p.ends_at > now() - interval '2 days' ORDER BY p.created_at DESC LIMIT 5" </dev/null
    step "orders since yesterday by customers holding a live credit voucher"
    vc -c "SELECT o.fulfillment_type, o.status, o.client_app, (o.credit_amount_minor > 0) AS credit_used, (o.delivery_fee_minor > 0) AS has_fee,
                  o.has_pending_ad_hoc_pricing AS unpriced_items, (o.external_kind IS NOT NULL) AS external, count(*) AS orders
             FROM orders o
            WHERE o.created_at > now() - interval '1 day'
              AND EXISTS (SELECT 1 FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id
                           WHERE c.assigned_customer_id = o.customer_id AND p.benefit = 'CREDIT' AND p.is_active)
            GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY 8 DESC" </dev/null
    if [ -n "${last4:-}" ]; then
      W="right(u.phone, 4) = '$last4' AND u.role = 'CUSTOMER' AND u.deleted_at IS NULL"
      step "one customer: phone ending $last4"
      vc -c "SELECT u.is_active, u.is_phone_verified, u.promo_verified_at::timestamp(0) AS promo_verified_at, u.promo_verification_method, u.created_at::timestamp(0) AS joined,
                    (SELECT count(*) FROM customer_devices d WHERE d.user_id = u.id) AS phones_known FROM users u WHERE $W" </dev/null
      vc -c "SELECT p.name, p.benefit, p.target, p.is_active, c.expires_at::timestamp(0) AS expires, c.disabled_at IS NOT NULL AS code_disabled, c.redeemed_order_id IS NOT NULL AS redeemed,
                    p.discount_value + coalesce((SELECT sum(e.amount_delta_minor) FROM hatly_credit_entries e WHERE e.promotion_code_id = c.id), 0) AS balance_minor
               FROM promotion_codes c JOIN promotions p ON p.id = c.promotion_id JOIN users u ON u.id = c.assigned_customer_id WHERE $W ORDER BY c.created_at DESC LIMIT 5" </dev/null
      vc -c "SELECT o.created_at::timestamp(0) AS created, o.status, o.fulfillment_type, o.client_app, o.subtotal_minor, o.delivery_fee_minor, o.delivery_fee_discount_minor,
                    o.promotion_discount_minor, o.credit_amount_minor, o.wallet_amount_minor, o.total_minor, o.amount_due_minor, o.has_pending_ad_hoc_pricing AS unpriced_items,
                    (o.external_kind IS NOT NULL) AS external
               FROM orders o JOIN users u ON u.id = o.customer_id WHERE $W ORDER BY o.created_at DESC LIMIT 5" </dev/null
    fi
    ;;
  broadcast-resend)
    # Owner 2026-12-25 ("resend the broadcast to the skipped customers"): a broadcast's recipients skipped on the per-customer daily cap
    # (SKIPPED_CAP) go back to PENDING and the broadcast back to SENDING, so the normal sender delivers it to them (inbox + push), once.
    # Customers who already got it are untouched. Without "apply" it only counts. One transaction, written to admin_audit_logs.
    read -r env bid mode extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    [[ "${bid:-}" =~ ^[0-9a-f]{8}$ ]] || { echo "second word must be the first 8 characters of the broadcast id"; exit 2; }
    [ -z "${mode:-}" ] || [ "$mode" = apply ] || { echo "third word, if given, must be apply"; exit 2; }
    br() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    step "broadcast $bid ($env)"
    br -c "SELECT left(b.id::text, 8) AS id, b.status, b.channels, b.created_at::timestamp(0) AS created,
                  (SELECT string_agg(r.status || ' ' || r.n, ', ') FROM (SELECT status, count(*) AS n FROM broadcast_recipients WHERE broadcast_id = b.id GROUP BY status) r) AS recipients
             FROM notification_broadcasts b WHERE b.id::text LIKE '$bid%'" </dev/null
    n="$(br -tA -c "SELECT count(*) FROM notification_broadcasts WHERE id::text LIKE '$bid%'" </dev/null)"
    [ "$n" = 1 ] || { echo "expected exactly one broadcast starting with $bid, found $n"; exit 2; }
    [ "${mode:-}" = apply ] || { echo "counts only; add apply to resend"; exit 0; }
    step "resend to the customers skipped on the daily cap"
    br <<SQL
BEGIN;
WITH b AS (SELECT id FROM notification_broadcasts WHERE id::text LIKE '$bid%' AND status = 'COMPLETED'),
     r AS (UPDATE broadcast_recipients SET status = 'PENDING' WHERE broadcast_id IN (SELECT id FROM b) AND status = 'SKIPPED_CAP' RETURNING broadcast_id),
     u AS (UPDATE notification_broadcasts SET status = 'SENDING', finished_at = NULL, updated_at = now() WHERE id IN (SELECT broadcast_id FROM r) RETURNING id)
INSERT INTO admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata)
SELECT NULL, 'OPS', 'broadcast.resent_skipped', 'broadcast', u.id::text,
       jsonb_build_object('recipients', (SELECT count(*) FROM r), 'via', 'ACTION=broadcast-resend')
FROM u;
COMMIT;
SQL
    step "after (the sender delivers within a minute or two)"
    sleep 60
    br -c "SELECT left(b.id::text, 8) AS id, b.status,
                  (SELECT string_agg(r.status || ' ' || r.n, ', ') FROM (SELECT status, count(*) AS n FROM broadcast_recipients WHERE broadcast_id = b.id GROUP BY status) r) AS recipients
             FROM notification_broadcasts b WHERE b.id::text LIKE '$bid%'" </dev/null
    ;;
  push-report)
    # READ-ONLY (owner 2026-12-22, "my brother's iPhone did not get the test broadcast"): phones registered for push by platform, the
    # last 3 days of broadcasts and their push results, grouped by status / skip reason / error code and by the platforms the customer
    # has registered. With [last4]: the same for the one customer whose phone ends in those 4 digits (no name, token or text printed).
    read -r env last4 extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    [ -z "${last4:-}" ] || [[ "$last4" =~ ^[0-9]{4}$ ]] || { echo "second word, if given, must be the last 4 digits of a phone"; exit 2; }
    pr() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    # error text cut to its code-like start; long token-like strings masked
    ERR="regexp_replace(left(coalesce(o.last_error, o.skip_reason, ''), 90), '[A-Za-z0-9_:-]{30,}', '<id>', 'g')"
    PLAT="coalesce((SELECT string_agg(DISTINCT t.platform, '+' ORDER BY t.platform) FROM device_tokens t WHERE t.user_id = o.recipient_user_id AND t.is_active AND t.deleted_at IS NULL), 'no phone registered')"
    step "customer phones registered for push ($env)"
    pr -c "SELECT t.platform, count(*) AS active_tokens, count(DISTINCT t.user_id) AS customers, max(t.updated_at)::timestamp(0) AS newest
             FROM device_tokens t JOIN users u ON u.id = t.user_id AND u.role = 'CUSTOMER'
            WHERE t.is_active AND t.deleted_at IS NULL GROUP BY t.platform ORDER BY t.platform" </dev/null
    step "broadcasts of the last 3 days"
    pr -c "SELECT left(b.id::text, 8) AS id, b.status, b.channels, b.created_at::timestamp(0) AS created, b.finished_at::timestamp(0) AS finished,
                  (SELECT string_agg(r.status || ' ' || r.n, ', ') FROM (SELECT status, count(*) AS n FROM broadcast_recipients WHERE broadcast_id = b.id GROUP BY status) r) AS recipients
             FROM notification_broadcasts b WHERE b.created_at > now() - interval '3 days' ORDER BY b.created_at" </dev/null
    step "push results of the last 3 days (broadcasts and voucher announcements), by the platforms the customer registered"
    pr -c "SELECT o.category, $PLAT AS phones, o.status, $ERR AS reason, count(*) AS n
             FROM notification_outbox o WHERE o.recipient_kind = 'CUSTOMER' AND o.created_at > now() - interval '3 days'
            GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 5 DESC" </dev/null
    if [ -n "${last4:-}" ]; then
      step "one customer: phone ending $last4"
      pr -c "SELECT u.role, u.is_active, u.preferred_language AS lang, t.platform, t.is_active AS token_active, t.created_at::timestamp(0) AS registered, t.updated_at::timestamp(0) AS refreshed
               FROM users u LEFT JOIN device_tokens t ON t.user_id = u.id AND t.deleted_at IS NULL
              WHERE right(u.phone, 4) = '$last4' AND u.role = 'CUSTOMER' AND u.deleted_at IS NULL ORDER BY t.updated_at DESC NULLS LAST" </dev/null
      pr -c "SELECT o.category, o.status, $ERR AS reason, o.attempts, o.created_at::timestamp(0) AS queued, o.sent_at::timestamp(0) AS sent
               FROM notification_outbox o JOIN users u ON u.id = o.recipient_user_id
              WHERE right(u.phone, 4) = '$last4' AND u.role = 'CUSTOMER' AND u.deleted_at IS NULL AND o.channel = 'PUSH'
              ORDER BY o.created_at DESC LIMIT 10" </dev/null
      pr -c "SELECT left(r.broadcast_id::text, 8) AS broadcast, r.status, r.attempts, r.sent_at::timestamp(0) AS sent
               FROM broadcast_recipients r JOIN users u ON u.id = r.customer_user_id
              WHERE right(u.phone, 4) = '$last4' AND u.role = 'CUSTOMER' AND r.created_at > now() - interval '3 days' ORDER BY r.created_at DESC" </dev/null
    fi
    ;;
  super-admin)
    # Owner decision 2026-12-12: a second super admin (the owner's brother) so each person has their own sign-in. The admin panel never
    # creates or edits super admins (staff-accounts.service.ts), so this is the one, logged way. The person must already have a Hatly
    # staff account with their own password (no password ever passes through here); this only changes the role.
    #   "<qa|prod> show"            list the dashboard's super admins and Hatly staff (phone shown as its last 4 digits)
    #   "<qa|prod> promote <last4>" the ONE active Hatly staff account (any level) whose phone ends in <last4> becomes a super admin
    #   "<qa|prod> demote <last4>"  the reverse (back to Admin level); refused if it would leave no super admin
    # The person is signed out once (session version +1) so the new role takes effect; each change is written to admin_audit_logs.
    read -r env what last4 extra <<<"$arg"
    case "$env" in
      prod) PG=hatly-prod-postgres-1 ;;
      qa)   PG=hatly-staging-postgres-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    bc() { $SUDO docker exec -i "$PG" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off "$@"' sh "$@"; }
    show() {
      bc -c "SELECT full_name, role, coalesce(staff_level,'-') AS level, '…' || right(phone, 4) AS phone, is_active, created_at::date AS created FROM users WHERE role IN ('SUPER_ADMIN','ADMIN') AND deleted_at IS NULL ORDER BY role DESC, created_at" </dev/null
    }
    case "$what" in
      show) step "super admins and Hatly staff ($env)"; show; exit 0 ;;
      promote|demote) [[ "${last4:-}" =~ ^[0-9]{4}$ ]] || { echo "$what needs the last 4 digits of the phone"; exit 2; } ;;
      *) echo "second word must be show, promote or demote"; exit 2 ;;
    esac
    step "before ($env)"; show
    step "$what …$last4"
    # One transaction per change: the guard, the role change, the sign-out and the audit row succeed or fail together.
    if [ "$what" = promote ]; then
      FROM_ROLE=ADMIN; FROM_LEVEL="TRUE"; TO_ROLE=SUPER_ADMIN; TO_LEVEL=NULL; AUDIT=staff.promoted_super_admin
    else
      FROM_ROLE=SUPER_ADMIN; FROM_LEVEL="TRUE"; TO_ROLE=ADMIN; TO_LEVEL="'ADMIN'"; AUDIT=staff.demoted_super_admin
    fi
    bc -v l4="$last4" <<SQL
BEGIN;
SELECT set_config('hatly.l4', :'l4', true) \g /dev/null
DO \$\$ DECLARE n int; others int; BEGIN
  SELECT count(*) INTO n FROM users WHERE role = '$FROM_ROLE' AND $FROM_LEVEL AND is_active AND deleted_at IS NULL
    AND right(phone, 4) = current_setting('hatly.l4');
  IF n <> 1 THEN RAISE EXCEPTION 'need exactly one active % account whose phone ends in %, found %', '$FROM_ROLE', current_setting('hatly.l4'), n; END IF;
  IF '$FROM_ROLE' = 'SUPER_ADMIN' THEN
    SELECT count(*) INTO others FROM users WHERE role = 'SUPER_ADMIN' AND is_active AND deleted_at IS NULL AND right(phone, 4) <> current_setting('hatly.l4');
    IF others < 1 THEN RAISE EXCEPTION 'refused: this would leave no active super admin'; END IF;
  END IF;
END \$\$;
WITH t AS (
  UPDATE users SET role = '$TO_ROLE', staff_level = $TO_LEVEL, session_version = session_version + 1, updated_at = now()
  WHERE role = '$FROM_ROLE' AND $FROM_LEVEL AND is_active AND deleted_at IS NULL AND right(phone, 4) = current_setting('hatly.l4')
  RETURNING id, full_name
)
INSERT INTO admin_audit_logs (actor_user_id, actor_role, action, target_type, target_id, metadata)
SELECT NULL, 'OPS', '$AUDIT', 'user', t.id::text,
       jsonb_build_object('fullName', t.full_name, 'from', '$FROM_ROLE', 'to', '$TO_ROLE', 'via', 'ACTION=super-admin')
FROM t;
COMMIT;
SQL
    step "after ($env)"; show
    ;;
  service-areas)
    # Read-only: the service areas, and how the 10 most recently saved addresses relate to them (mode, zone or not, distance in km
    # from each active area's centre vs its radius). No names, phones or address text are printed.
    $SUDO docker exec -i hatly-prod-postgres-1 sh -c 'psql -X -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off' <<'SQL'
\echo '== service areas'
SELECT name, is_active, round(center_latitude::numeric, 5) AS lat, round(center_longitude::numeric, 5) AS lng, radius_meters FROM service_areas WHERE deleted_at IS NULL ORDER BY name;
\echo '== delivery zones'
SELECT z.id AS zone_id, z.name AS zone_en, z.name_ar AS zone_ar,
       coalesce(to_jsonb(z)->'areas', '[]'::jsonb) AS existing_neighborhoods_ar,
       z.is_active, z.delivery_fee_minor / 100.0 AS fee_egp, a.name AS service_area,
       (SELECT count(*) FROM addresses ad WHERE ad.delivery_zone_id = z.id) AS linked_addresses
  FROM delivery_zones z JOIN service_areas a ON a.id = z.service_area_id
 ORDER BY a.name, z.display_order;
\echo '== hubs (PD-024)'
SELECT name, round(hub_latitude::numeric, 6) AS hub_lat, round(hub_longitude::numeric, 6) AS hub_lng, hub_free_radius_meters,
       far_store_surcharge_per_km_minor / 100.0 AS surcharge_egp_per_km
  FROM service_areas WHERE deleted_at IS NULL ORDER BY name;
\echo '== pricing settings (minor units)'
SELECT key, value FROM business_config
 WHERE deleted_at IS NULL AND (key LIKE 'REGISTERED\_VENDOR\_%' OR key = 'HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER') ORDER BY key;
\echo '== village / neighborhood centre points (pipe-separated, owner 2026-12-06: distance-to-hub table)'
\pset format unaligned
\pset fieldsep '|'
SELECT a.name AS area, z.zone_name, z.zone_name_ar, z.name, z.name_ar, z.is_active, z.parent_is_active, z.delivery_fee_minor / 100.0 AS zone_fee_egp,
       round(z.representative_latitude::numeric, 6) AS lat, round(z.representative_longitude::numeric, 6) AS lng
  FROM delivery_zones z JOIN service_areas a ON a.id = z.service_area_id
 WHERE z.is_selectable AND a.deleted_at IS NULL
 ORDER BY a.name, z.display_order, z.zone_name_ar, z.area_order, z.name_ar;
\pset format aligned
\echo '== active store branches: delivery on? in which service area?'
SELECT v.name AS store, b.name AS branch, b.is_active, b.is_open, b.delivery_enabled, b.pickup_enabled, coalesce(a.name, '(none)') AS service_area
  FROM vendor_branches b JOIN vendors v ON v.id = b.vendor_id LEFT JOIN service_areas a ON a.id = b.service_area_id
 WHERE b.deleted_at IS NULL AND v.is_active ORDER BY v.name, b.name;
\echo '== the address(es) matching the checkout screenshot (settings only)'
SELECT to_char(ad.created_at, 'YYYY-MM-DD HH24:MI') AS saved, ad.is_active, coalesce(ad.mode, 'legacy') AS mode, (ad.delivery_zone_id IS NOT NULL) AS has_zone,
       coalesce(z.is_active::text, '-') AS zone_active, (ad.latitude IS NOT NULL) AS has_pin,
       round(ad.latitude::numeric, 3) AS lat3, round(ad.longitude::numeric, 3) AS lng3
  FROM addresses ad LEFT JOIN delivery_zones z ON z.id = ad.delivery_zone_id
 WHERE ad.line1 ILIKE '%فتحي خليل%' OR ad.street ILIKE '%فتحي خليل%' OR ad.formatted_address ILIKE '%فتحي خليل%' ORDER BY ad.created_at DESC LIMIT 5;
\echo '== latest saved addresses vs active areas (km from centre / radius km)'
SELECT to_char(ad.created_at, 'YYYY-MM-DD HH24:MI') AS saved, coalesce(ad.mode, 'legacy') AS mode, (ad.delivery_zone_id IS NOT NULL) AS has_zone,
       (ad.latitude IS NOT NULL) AS has_pin, a.name AS area,
       round((6371 * acos(least(1, cos(radians(a.center_latitude)) * cos(radians(ad.latitude)) * cos(radians(ad.longitude) - radians(a.center_longitude)) + sin(radians(a.center_latitude)) * sin(radians(ad.latitude)))))::numeric, 2) AS km_from_centre,
       round(a.radius_meters / 1000.0, 2) AS radius_km
  FROM (SELECT * FROM addresses WHERE is_active ORDER BY created_at DESC LIMIT 10) ad
  LEFT JOIN service_areas a ON a.is_active AND a.deleted_at IS NULL AND ad.latitude IS NOT NULL
 ORDER BY ad.created_at DESC;
SQL
    ;;

  wasaly-dispatch)
    # Read-only (owner question 2026-12-13): why Wasaly orders are not sent to a driver automatically. The last 15 Wasaly orders with
    # the automatic-assignment outcome and alerts — order numbers, statuses, times and system reason text only (no personal data).
    $SUDO docker exec -i hatly-prod-postgres-1 sh -c "psql -X -q -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -P pager=off" <<'SQL'
\echo '== automatic assignment switch'
SELECT key, value FROM business_config WHERE key IN ('AUTOMATIC_DISPATCH_ENABLED', 'EARLY_DISPATCH_ENABLED');
\echo '== last 15 Wasaly orders'
SELECT o.order_number, o.status, o.payment_method, o.created_at,
       (SELECT min(d.assigned_at) FROM deliveries d WHERE d.order_id = o.id) AS first_assigned,
       (SELECT count(*) FROM dispatch_attempts a WHERE a.order_id = o.id) AS auto_attempts,
       (SELECT a.outcome || ': ' || left(coalesce(a.detail, ''), 120) FROM dispatch_attempts a WHERE a.order_id = o.id ORDER BY a.created_at LIMIT 1) AS first_attempt,
       (SELECT string_agg(DISTINCT d.reason, ',') FROM dispatch_alerts d WHERE d.order_id = o.id AND d.deleted_at IS NULL) AS alerts,
       (SELECT string_agg(DISTINCT e.actor_role::text, ',') FROM order_status_events e WHERE e.order_id = o.id AND e.to_status::text = 'ASSIGNED_TO_DRIVER') AS assigned_by
  FROM orders o
 WHERE o.external_kind IS NULL AND EXISTS (SELECT 1 FROM order_vendor_segments s WHERE s.order_id = o.id AND s.ad_hoc_service_type_snapshot = 'DELIVER_TO_PLACE')
 ORDER BY o.created_at DESC LIMIT 15;
\echo '== same, Hatly requests for comparison (last 5)'
SELECT o.order_number, o.status, o.created_at,
       (SELECT count(*) FROM dispatch_attempts a WHERE a.order_id = o.id) AS auto_attempts,
       (SELECT a.outcome || ': ' || left(coalesce(a.detail, ''), 120) FROM dispatch_attempts a WHERE a.order_id = o.id ORDER BY a.created_at LIMIT 1) AS first_attempt
  FROM orders o
 WHERE o.external_kind IS NULL AND EXISTS (SELECT 1 FROM order_vendor_segments s WHERE s.order_id = o.id AND s.ad_hoc_service_type_snapshot = 'BUY_FROM_PLACE')
 ORDER BY o.created_at DESC LIMIT 5;
SQL
    ;;
  order-trace)
    # Read-only (owner request 2026-12-13): why an order is stuck. ARG = order number (HT-100158 or 158). Statuses, flags, counts and
    # times only — no names, phones, addresses, item text or money details, so it is safe in the (possibly public) Actions log.
    # ARG may start with "qa" or "prod" (default prod) and may list up to 6 orders: "qa 186 187 189" (owner request 2026-12-13).
    read -r -a words <<<"$arg"
    PG=hatly-prod-postgres-1; BE=hatly-prod-backend-1
    case "${words[0]:-}" in qa) PG=hatly-staging-postgres-1; BE=hatly-staging-backend-1; words=("${words[@]:1}");; prod) words=("${words[@]:1}");; esac
    (( ${#words[@]} >= 1 && ${#words[@]} <= 6 )) || { echo "ARG: [qa|prod] then 1 to 6 order numbers"; exit 2; }
    for w in "${words[@]}"; do
    num="${w#HT-}"; num="${num#ht-}"
    [[ "$num" =~ ^[0-9]{1,9}$ ]] || { echo "ARG must be an order number like HT-100158"; exit 2; }
    (( num < 100000 )) && num=$((100000 + num))
    ord="HT-$num"
    step "order $ord ($PG)"
    $SUDO docker exec -i "$PG" sh -c "psql -X -q -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -P pager=off -v ord=$ord" <<'SQL'
\echo '== order'
SELECT o.order_number, o.status, o.fulfillment_type, o.payment_method, o.has_pending_ad_hoc_pricing, o.requires_price_confirmation,
       o.price_acknowledgement_only, o.price_confirmation_due_at, o.price_confirmed_at, o.created_at, o.updated_at
  FROM orders o WHERE o.order_number = :'ord';
\echo '== store parts (segments)'
SELECT left(s.id::text, 8) AS segment, s.group_type, s.status, s.picked_up_at, s.ad_hoc_service_type_snapshot AS service,
       count(i.id) FILTER (WHERE i.removed_at IS NULL) AS items,
       count(i.id) FILTER (WHERE i.removed_at IS NULL AND i.product_id IS NULL) AS custom_items,
       count(i.id) FILTER (WHERE i.removed_at IS NULL AND i.product_id IS NULL AND i.actual_amount_minor IS NULL) AS custom_unpriced,
       count(i.id) FILTER (WHERE i.removed_at IS NULL AND i.pricing_unit_snapshot = 'WEIGHT' AND i.actual_weight_grams IS NULL) AS weight_missing,
       count(i.id) FILTER (WHERE i.removed_at IS NOT NULL) AS removed,
       (SELECT count(*) FROM order_pickup_photos p WHERE p.order_vendor_segment_id = s.id AND p.photo_url IS NOT NULL) AS pickup_photos
  FROM orders o JOIN order_vendor_segments s ON s.order_id = o.id AND s.deleted_at IS NULL
  LEFT JOIN order_items i ON i.order_vendor_segment_id = s.id
 WHERE o.order_number = :'ord' GROUP BY s.id ORDER BY s.created_at;
\echo '== delivery (driver shown by short id)'
SELECT left(d.id::text, 8) AS delivery, left(d.driver_id::text, 8) AS driver, d.assigned_at, d.early_assigned_at, d.acknowledged_at,
       d.picked_up_at, d.delivered_at, d.deleted_at, dr.is_online, dr.is_available
  FROM orders o JOIN deliveries d ON d.order_id = o.id LEFT JOIN drivers dr ON dr.id = d.driver_id
 WHERE o.order_number = :'ord' ORDER BY d.assigned_at;
\echo '== payment'
SELECT p.status, p.electronic_method, p.claimed_at FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.order_number = :'ord';
\echo '== order status history'
SELECT e.created_at, e.from_status, e.to_status, e.actor_role FROM orders o JOIN order_status_events e ON e.order_id = o.id
 WHERE o.order_number = :'ord' ORDER BY e.created_at;
\echo '== automatic assignment attempts (system text only)'
SELECT a.created_at, a.outcome, left(a.driver_id::text, 8) AS driver, left(coalesce(a.detail, ''), 140) AS detail
  FROM orders o JOIN dispatch_attempts a ON a.order_id = o.id WHERE o.order_number = :'ord' ORDER BY a.created_at;
\echo '== dispatch alerts'
SELECT d.created_at, d.reason, d.resolved_at FROM orders o JOIN dispatch_alerts d ON d.order_id = o.id
 WHERE o.order_number = :'ord' AND d.deleted_at IS NULL ORDER BY d.created_at;
\echo '== store part history (reason codes only)'
SELECT e.created_at, left(e.segment_id::text, 8) AS segment, e.to_status, split_part(coalesce(e.reason, ''), ':', 1) AS reason_code
  FROM orders o JOIN order_vendor_segments s ON s.order_id = o.id JOIN order_vendor_segment_events e ON e.segment_id = s.id
 WHERE o.order_number = :'ord' ORDER BY e.created_at;
\echo '== automatic assignment settings'
SELECT key, value FROM business_config WHERE key IN ('AUTOMATIC_DISPATCH_ENABLED', 'EARLY_DISPATCH_ENABLED', 'DISPATCH_ONE_ZONE_PER_DRIVER',
       'DISPATCH_PREFERRED_RADIUS_METERS', 'MAX_BICYCLE_PICKUP_DISTANCE_METERS', 'MAPS_ENABLED') ORDER BY key;
\echo '== where automatic assignment starts (same rules as the server: store / Hatly pickup / External start / Wasaly customer address)'
WITH o AS (SELECT * FROM orders WHERE order_number = :'ord'),
 seg AS (SELECT s.* FROM order_vendor_segments s JOIN o ON s.order_id = o.id WHERE s.deleted_at IS NULL ORDER BY s.created_at LIMIT 1),
 pt AS (
  SELECT CASE
     WHEN seg.group_type::text = 'AD_HOC_SERVICE' AND (seg.ad_hoc_service_type_snapshot::text = 'BUY_FROM_PLACE' OR o.external_kind IS NOT NULL) THEN seg.ad_hoc_pickup_latitude_snapshot
     WHEN seg.group_type::text = 'AD_HOC_SERVICE' THEN (o.delivery_address_snapshot->>'latitude')::double precision
     ELSE (SELECT b.latitude FROM vendor_branches b WHERE b.id = coalesce((o.delivery_fee_breakdown_snapshot->'vendorSequence'->0->>'vendorBranchId')::uuid, seg.vendor_branch_id)) END AS lat,
   CASE
     WHEN seg.group_type::text = 'AD_HOC_SERVICE' AND (seg.ad_hoc_service_type_snapshot::text = 'BUY_FROM_PLACE' OR o.external_kind IS NOT NULL) THEN seg.ad_hoc_pickup_longitude_snapshot
     WHEN seg.group_type::text = 'AD_HOC_SERVICE' THEN (o.delivery_address_snapshot->>'longitude')::double precision
     ELSE (SELECT b.longitude FROM vendor_branches b WHERE b.id = coalesce((o.delivery_fee_breakdown_snapshot->'vendorSequence'->0->>'vendorBranchId')::uuid, seg.vendor_branch_id)) END AS lng,
   seg.group_type, seg.ad_hoc_service_type_snapshot AS service, o.external_kind
  FROM o, seg)
SELECT pt.group_type, pt.service, pt.external_kind, (pt.lat IS NOT NULL) AS has_start_point,
       (SELECT a.name FROM service_areas a WHERE a.is_active AND pt.lat IS NOT NULL
           AND 2 * 6371000 * asin(sqrt(power(sin(radians(pt.lat - a.center_latitude) / 2), 2) + cos(radians(a.center_latitude)) * cos(radians(pt.lat)) * power(sin(radians(pt.lng - a.center_longitude) / 2), 2))) <= a.radius_meters
         ORDER BY 2 * 6371000 * asin(sqrt(power(sin(radians(pt.lat - a.center_latitude) / 2), 2) + cos(radians(a.center_latitude)) * cos(radians(pt.lat)) * power(sin(radians(pt.lng - a.center_longitude) / 2), 2))) LIMIT 1) AS start_service_area
  FROM pt;
\echo '== every driver switched online: each rule automatic assignment checks (short ids, yes/no only)'
SELECT left(d.id::text, 8) AS driver, d.is_available AS available, d.verification_status AS verified, d.accepting_new_orders AS accepting,
       CASE WHEN d.last_seen_at IS NULL THEN 'never' ELSE (extract(epoch FROM now() - d.last_seen_at)::int)::text || ' s ago' END AS app_last_seen,
       (d.last_seen_at IS NOT NULL AND d.last_seen_at >= now() - interval '3 minutes') AS app_fresh,
       (d.last_latitude IS NOT NULL) AS has_location,
       coalesce(v.is_bicycle, false) AS bicycle,
       (SELECT a.name FROM service_areas a WHERE a.is_active AND d.last_latitude IS NOT NULL
           AND 2 * 6371000 * asin(sqrt(power(sin(radians(d.last_latitude - a.center_latitude) / 2), 2) + cos(radians(a.center_latitude)) * cos(radians(d.last_latitude)) * power(sin(radians(d.last_longitude - a.center_longitude) / 2), 2))) <= a.radius_meters
         ORDER BY 2 * 6371000 * asin(sqrt(power(sin(radians(d.last_latitude - a.center_latitude) / 2), 2) + cos(radians(a.center_latitude)) * cos(radians(d.last_latitude)) * power(sin(radians(d.last_longitude - a.center_longitude) / 2), 2))) LIMIT 1) AS driver_service_area,
       (SELECT count(*) FROM deliveries x JOIN orders oo ON oo.id = x.order_id WHERE x.driver_id = d.id AND x.deleted_at IS NULL
           AND oo.status::text IN ('ASSIGNED_TO_DRIVER', 'PICKED_UP', 'ON_THE_WAY')) AS active_orders,
       GREATEST(1, coalesce(d.capacity_override, v.max_active_deliveries, 1)) AS capacity
  FROM drivers d LEFT JOIN vehicle_types v ON v.id = d.vehicle_type_id
 WHERE d.is_online ORDER BY d.last_seen_at DESC NULLS LAST;
SQL
    step "server errors for this order (last 3 days; 5xx only — refusals are not logged)"
    oid="$($SUDO docker exec -i "$PG" sh -c "psql -X -At -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -v ord=$ord" <<<"SELECT o.id || ' ' || coalesce(string_agg(d.id::text, ' '), '') FROM orders o LEFT JOIN deliveries d ON d.order_id = o.id WHERE o.order_number = :'ord' GROUP BY o.id;")"
    if [ -n "$oid" ]; then
      pat="$(echo $oid | tr ' ' '|')"
      $SUDO docker logs --since 72h "$BE" 2>&1 | grep -E "$pat" | grep -iE 'error|exception|status 5' \
        | sed -E 's/"ip":"[^"]*"/"ip":"-"/g; s/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/<id>/g' | cut -c1-300 | tail -20 || echo "(none)"
    else
      echo "order $ord not found"
    fi
    done
    ;;

  fee-matrix)
    # Read-only (owner request 2026-12-11): prices every store branch x every neighborhood / village (store order, Hatly, Wasally) with the
    # server's own compiled pricing code, and checks saved map pins against their chosen neighborhood. ARG="qa|prod [road-call cap]", or ARG="qa|prod orders last|<order numbers>", or ARG="qa|prod address <order numbers>".
    # A READ ONLY database transaction; the map cache is kept in memory (Redis is not touched); no customer details are printed.
    # Cap 0 (default) = straight line x 1.3 for every distance (no map cost); a cap >= the number of pairs uses real road distances.
    read -r env cap extra <<<"$arg"
    case "$env" in
      prod) BE=hatly-prod-backend-1 ;;
      qa)   BE=hatly-staging-backend-1 ;;
      *) echo "first word must be qa or prod"; exit 2 ;;
    esac
    F="$PD/incoming/fee-matrix.js"; [ -s "$F" ] || { echo "fee-matrix.js was not uploaded"; exit 2; }
    if [ "$cap" = address ]; then
      # ARG="qa|prod address <order numbers>" (owner 2026-12-16): does each order's address match the neighborhood it was priced on?
      # Place names, distances and counts only (no names, phones, typed address text or coordinates).
      ords="${extra:-}"; [[ "$ords" =~ ^[A-Za-z0-9\ -]{1,50}$ ]] || { echo "order numbers: letters, digits and dashes only"; exit 2; }
      step "address check ($env): $ords"
      $SUDO docker exec -i -e FM_ADDRESS="$ords" "$BE" node - < "$F"
      exit 0
    fi
    if [ "$cap" = orders ]; then
      # ARG="qa orders last" (the 30 newest orders) or ARG="qa orders <order number> ...": how each order's fee was worked out.
      ords="${extra:-last}"; [[ "$ords" =~ ^[A-Za-z0-9\ -]{1,50}$ ]] || { echo "order numbers: letters, digits and dashes only"; exit 2; }
      step "order fees ($env): $ords"
      $SUDO docker exec -i -e FM_ORDERS="$ords" "$BE" node - < "$F"
      exit 0
    fi
    [ -z "${extra:-}" ] || { echo "too many words"; exit 2; }
    cap="${cap:-0}"; [[ "$cap" =~ ^[0-9]{1,4}$ ]] || { echo "second word must be a number of road calls (0-9999), or orders"; exit 2; }
    step "fee test ($env, road-call cap $cap)"
    $SUDO docker exec -i -e FM_ROAD_CAP="$cap" "$BE" node - < "$F"
    ;;

  menus)
    # Read-only (owner 2026-12-06, new menus): every store with its branches and item counts, then the full menu (categories, items,
    # option groups and choices, in their sort order) of the stores whose English name contains one of the words in ARG
    # (e.g. ARG="hema santorini"). Menu data only: no phones, addresses, people or orders.
    words="$(printf '%s' "$arg" | tr -cd 'A-Za-z ' | tr 'A-Z' 'a-z' | xargs)"
    pat="${words// /|}"; pat="${pat:-^$}"
    $SUDO docker exec -i -e PAT="$pat" hatly-prod-postgres-1 sh -c 'psql -X -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -P pager=off -v pat="$PAT"' <<'SQL'
\echo '== stores (branch: active / open / items / categories / sector)'
SELECT v.name AS store, v.name_ar AS store_ar, v.is_active AS store_active, b.id AS branch_id, b.name AS branch, b.is_active, b.is_open,
       (SELECT count(*) FROM products p WHERE p.vendor_branch_id = b.id AND p.deleted_at IS NULL) AS items,
       (SELECT count(*) FROM product_categories c WHERE c.vendor_branch_id = b.id AND c.deleted_at IS NULL) AS categories,
       coalesce(s.name, '-') AS sector
  FROM vendors v LEFT JOIN vendor_branches b ON b.vendor_id = v.id AND b.deleted_at IS NULL
  LEFT JOIN marketplace_sectors s ON s.id = b.marketplace_sector_id
 WHERE v.deleted_at IS NULL ORDER BY v.name, b.name;
\echo '== full menus (pipe-separated). C rows: branch|order|category|id. I rows: branch|category order|category|item order|id|en|ar|price EGP|available|description ar|photo|option groups'
\pset format unaligned
\pset fieldsep '|'
SELECT 'C' AS k, b.name, c.sort_order, c.name || ' / ' || coalesce(c.name_ar, '') || CASE WHEN c.is_active THEN '' ELSE ' (hidden)' END, c.id
  FROM product_categories c JOIN vendor_branches b ON b.id = c.vendor_branch_id JOIN vendors v ON v.id = b.vendor_id
 WHERE c.deleted_at IS NULL AND b.deleted_at IS NULL AND lower(v.name) ~ :'pat' ORDER BY b.name, c.sort_order;
SELECT 'I' AS k, b.name, c.sort_order, c.name, p.sort_order, p.id, p.name, p.name_ar, p.price_minor / 100.0, p.is_available,
       coalesce(p.description_ar, ''), (p.image_url IS NOT NULL) AS has_photo,
       (SELECT string_agg(o.sort_order || ':' || o.name || '/' || coalesce(o.name_ar, '') || ' req=' || o.is_required || ' multi=' || o.allows_multiple
                          || ' ' || o.min_selections || '-' || coalesce(o.max_selections::text, '') || ' [' ||
                          (SELECT string_agg(ov.name || '/' || coalesce(ov.name_ar, '') || '/' || ov.price_delta_minor / 100.0, ', ' ORDER BY ov.sort_order)
                             FROM product_option_values ov WHERE ov.option_id = o.id AND ov.deleted_at IS NULL) || ']', ' ; ' ORDER BY o.sort_order)
          FROM product_options o WHERE o.product_id = p.id AND o.deleted_at IS NULL) AS groups
  FROM products p JOIN vendor_branches b ON b.id = p.vendor_branch_id JOIN vendors v ON v.id = b.vendor_id
  LEFT JOIN product_categories c ON c.id = p.category_id
 WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL AND lower(v.name) ~ :'pat' ORDER BY b.name, c.sort_order, p.sort_order, p.name;
SQL
    ;;

  maps-check|maps-on|maps-off)
    # Never enable a legacy client or deploy an untested/restricted key. maps-check is a read-only
    # preflight against BOTH APIs, from the actual backend container/network, with no production env change.
    if [ "$action" != maps-off ]; then
      SRC="$PD/current/apps/backend/src/modules/location/providers/google-maps.provider.ts"
      [ -f "$SRC" ] && grep -q 'routes.googleapis.com/directions/v2:computeRoutes' "$SRC" || {
        echo "REFUSED: live release still uses legacy/unknown Maps endpoint — deploy Routes-capable backend first"
        exit 2
      }
      KEYF="$PD/.maps-key"
      [ -s "$KEYF" ] || { echo "REFUSED: Google API key was not supplied by GitHub Actions secret"; exit 2; }
      KEY="$(cat "$KEYF")"; rm -f "$KEYF"
      [[ "$KEY" =~ ^[A-Za-z0-9_-]{30,60}$ ]] || { echo "REFUSED: invalid Google API key format"; exit 2; }
      step "Google Routes + Geocoding preflight from the live backend container (no secret printed)"
      # The secret is piped via stdin, never passed as a shell argument, URL in process args,
      # GitHub file, or stdout. Do not turn on Maps if either API rejects the server's IP/key.
      if ! printf '%s' "$KEY" | $SUDO docker exec -i hatly-prod-backend-1 node -e '
        (async () => {
          const key = require("fs").readFileSync(0, "utf8").trim();
          console.log("Credential check: Google API key ends in …" + key.slice(-4) + " (only 4-character suffix shown)");
          const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
          url.searchParams.set("latlng", "30.0444,31.2357");
          url.searchParams.set("region", "eg");
          url.searchParams.set("language", "ar");
          url.searchParams.set("key", key);
          const geocode = await fetch(url, {signal: AbortSignal.timeout(15000)});
          if (!geocode.ok) throw new Error("Geocoding HTTP " + geocode.status);
          const geoResult = await geocode.json();
          if (geoResult.status !== "OK" || !geoResult.results?.length) {
            const safeDetail = String(geoResult.error_message || "").replaceAll(key, "[REDACTED]")
              .replace(/AIza[0-9A-Za-z_-]+/g, "[REDACTED]").slice(0, 220);
            throw new Error("Geocoding " + String(geoResult.status) + " " + safeDetail);
          }
          console.log("PASS Geocoding from production backend network");
          const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Goog-Api-Key": key,
              "X-Goog-FieldMask": "routes.distanceMeters,routes.duration"
            },
            body: JSON.stringify({
              origin: {location:{latLng:{latitude:30.0444,longitude:31.2357}}},
              destination: {location:{latLng:{latitude:30.058,longitude:31.246}}},
              travelMode: "DRIVE",
              routingPreference: "TRAFFIC_UNAWARE"
            }),
            signal: AbortSignal.timeout(15000)
          });
          if (!response.ok) {
            const errorPayload = await response.json().catch(() => ({}));
            const errorInfo = errorPayload?.error || {};
            const reasons = (errorInfo.details || []).flatMap(x => x?.reason ? [x.reason] : x?.metadata?.reason ? [x.metadata.reason] : []);
            // Google sometimes explains 400 errors only in 'message'. Strip the actual key and any
            // key-shaped string; show at most 220 chars, never a URL or unredacted provider payload.
            const safeMessage = String(errorInfo.message || "").replaceAll(key, "[REDACTED]")
              .replace(/AIza[0-9A-Za-z_-]+/g, "[REDACTED]")
              .slice(0, 220);
            throw new Error("Routes HTTP " + response.status + " " + String(errorInfo.status || "unknown") +
              " reason=" + reasons.join(",").slice(0, 80) + " message=" + safeMessage);
          }
          const body = await response.json();
          const route = body.routes?.[0];
          if (!Number.isFinite(route?.distanceMeters) || !Number.isFinite(Number.parseFloat(route?.duration)))
            throw new Error("Routes returned no valid road distance/duration");
          console.log("PASS Routes distance/duration + Geocoding from production backend network");
        })().catch((e) => {
          console.error("FAIL Google Maps preflight: " + e.message.replace(/AIza[0-9A-Za-z_-]+/g, "[REDACTED]"));
          process.exitCode = 1;
        });
      '; then
        echo "REFUSED: provider validation failed — production settings unchanged"
        exit 2
      fi
      if [ "$action" = maps-check ]; then
        echo "MAPS CHECK PASSED — provider remains unchanged (no restart)"
        exit 0
      fi
    fi

    ENVF="$PD/.env.production"
    BAK="$ENVF.bak-$(date -u +%Y%m%dT%H%M%SZ)"
    $SUDO cp -p "$ENVF" "$BAK"
    $SUDO sed -i '/^MAPS_PROVIDER=/d; /^GOOGLE_MAPS_API_KEY=/d' "$ENVF"
    if [ "$action" = maps-on ]; then
      printf 'MAPS_PROVIDER=google\nGOOGLE_MAPS_API_KEY=%s\n' "$KEY" | $SUDO tee -a "$ENVF" >/dev/null
      unset KEY
      echo "Google Maps enabled in server environment (key hidden)"
    else
      echo 'MAPS_PROVIDER=none' | $SUDO tee -a "$ENVF" >/dev/null
      echo "Google Maps disabled — delivery zones remain the documented fallback"
    fi
    step "env check"
    if ! "$PD/current/deploy/production/prod.sh" env-check; then
      echo "ENV CHECK FAILED — restoring previous settings (no restart)"
      $SUDO cp -p "$BAK" "$ENVF"
      exit 1
    fi
    step "restart apps"
    if ! "$PD/current/deploy/production/prod.sh" apps; then
      echo "RESTART FAILED — restoring previous Maps settings and restarting"
      $SUDO cp -p "$BAK" "$ENVF"
      "$PD/current/deploy/production/prod.sh" apps || true
      exit 1
    fi
    sleep 10
    if ! $SUDO docker exec hatly-prod-backend-1 curl -fsS -m 5 http://127.0.0.1:3000/api/v1/health/ready >/dev/null 2>&1; then
      echo "BACKEND UNHEALTHY — restoring previous Maps settings and restarting"
      $SUDO cp -p "$BAK" "$ENVF"
      "$PD/current/deploy/production/prod.sh" apps || true
      exit 1
    fi
    expected_mode=none
    [ "$action" = maps-on ] && expected_mode=google
    actual_mode="$($SUDO docker exec hatly-prod-backend-1 node -e 'process.stdout.write(process.env.MAPS_PROVIDER || "")')"
    if [ "$actual_mode" != "$expected_mode" ]; then
      echo "MAPS MODE MISMATCH: the running backend did not load the requested setting — restoring previous environment"
      $SUDO cp -p "$BAK" "$ENVF"
      "$PD/current/deploy/production/prod.sh" apps || true
      exit 1
    fi
    echo "PASS live backend MAPS_PROVIDER=$actual_mode"
    "$PD/current/deploy/production/prod.sh" status
    ;;
  push-check|push-on|push-off)
    # Phone push (Firebase Cloud Messaging), owner decision 2026-12-06: Production only — QA keeps no push key (qa-refresh refuses one).
    # The service-account JSON arrives from the GitHub secret PROD_FCM_SERVICE_ACCOUNT_JSON as a 0600 file, is read once and deleted.
    # It is checked from the live backend container: right project, a service account, Google accepts it, and a dry-run send reaches
    # FCM (no message is delivered: dry run to a placeholder token). Nothing of the key is printed; only the project id and the
    # last 4 characters of the account's key id. push-check changes nothing; push-on/push-off back up the settings and roll back on failure.
    FCM_PROJECT_EXPECTED=hatly-production-5791a
    if [ "$action" != push-off ]; then
      KEYF="$PD/.fcm-key"
      [ -s "$KEYF" ] || { echo "REFUSED: the Firebase service-account key was not supplied by the GitHub Actions secret"; exit 2; }
      step "Firebase key preflight from the live backend container (no secret printed)"
      # stdout = the three env lines (kept in a variable, never echoed); stderr = the readable result.
      if ! FCM_LINES="$($SUDO docker exec -i -e EXPECTED="$FCM_PROJECT_EXPECTED" hatly-prod-backend-1 node -e '
        (async () => {
          const fail = (m) => { console.error("FAIL " + m); process.exit(1); };
          let sa; try { sa = JSON.parse(require("fs").readFileSync(0, "utf8")); } catch { fail("the secret is not the JSON file Firebase downloads"); }
          if (sa.type !== "service_account") fail("the JSON is not a service-account key (type " + String(sa.type).slice(0, 30) + ")");
          if (sa.project_id !== process.env.EXPECTED) fail("the key belongs to Firebase project \"" + String(sa.project_id).slice(0, 60) + "\", expected \"" + process.env.EXPECTED + "\"");
          if (!/^[^@\s]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(String(sa.client_email))) fail("client_email is not a service-account address");
          if (!String(sa.private_key).includes("BEGIN PRIVATE KEY")) fail("private_key is not a PEM private key");
          console.error("Key: project " + sa.project_id + ", key id ends in …" + String(sa.private_key_id || "").slice(-4));
          const { initializeApp, cert } = require("firebase-admin/app");
          const { getMessaging } = require("firebase-admin/messaging");
          const app = initializeApp({ credential: cert({ projectId: sa.project_id, clientEmail: sa.client_email, privateKey: sa.private_key }) }, "preflight");
          try { await app.options.credential.getAccessToken(); } catch (e) { fail("Google refused the key (" + String(e.code || "auth") + ")"); }
          console.error("PASS Google accepted the service-account key");
          try {
            await getMessaging(app).send({ token: "hatly-preflight-not-a-device", notification: { title: "preflight", body: "dry run" } }, true);
          } catch (e) {
            const ok = ["messaging/invalid-argument", "messaging/registration-token-not-registered", "messaging/invalid-registration-token"];
            if (!ok.includes(e.code)) fail("Firebase Cloud Messaging refused the dry run (" + String(e.code).slice(0, 60) + ") — is the Cloud Messaging API enabled for the project?");
          }
          console.error("PASS dry-run send reached Firebase Cloud Messaging (nothing delivered)");
          const pk = sa.private_key.replace(/\r?\n/g, "\\n");
          if (/[\x00-\x1f]/.test(pk + sa.client_email + sa.project_id)) fail("unexpected control characters in the key");
          process.stdout.write("FCM_PROJECT_ID=" + sa.project_id + "\nFCM_CLIENT_EMAIL=" + sa.client_email + "\nFCM_PRIVATE_KEY=" + pk + "\n");
        })().catch((e) => { console.error("FAIL preflight (" + String(e && e.code || "error").slice(0, 60) + ")"); process.exit(1); });
      ' < "$KEYF")"; then
        rm -f "$KEYF"; unset FCM_LINES
        echo "REFUSED: Firebase key validation failed — production settings unchanged"
        exit 2
      fi
      rm -f "$KEYF"
      if [ "$action" = push-check ]; then
        unset FCM_LINES
        echo "PUSH CHECK PASSED — settings unchanged (no restart)"
        exit 0
      fi
    fi

    ENVF="$PD/.env.production"
    BAK="$ENVF.bak-$(date -u +%Y%m%dT%H%M%SZ)"
    $SUDO cp -p "$ENVF" "$BAK"
    $SUDO sed -i '/^FCM_PROJECT_ID=/d; /^FCM_CLIENT_EMAIL=/d; /^FCM_PRIVATE_KEY=/d; /^ALLOW_MISSING_PUSH_PROVIDER=/d' "$ENVF"
    if [ "$action" = push-on ]; then
      printf '%s\n' "$FCM_LINES" | $SUDO tee -a "$ENVF" >/dev/null
      unset FCM_LINES
      echo "Phone push enabled in the server settings (key hidden)"
    else
      echo 'ALLOW_MISSING_PUSH_PROVIDER=true' | $SUDO tee -a "$ENVF" >/dev/null
      echo "Phone push disabled — in-app notifications keep working"
    fi
    restore() { echo "$1 — restoring the previous push settings"; $SUDO cp -p "$BAK" "$ENVF"; "$PD/current/deploy/production/prod.sh" apps || true; exit 1; }
    step "env check"
    if ! "$PD/current/deploy/production/prod.sh" env-check; then
      echo "ENV CHECK FAILED — restoring previous settings (no restart)"; $SUDO cp -p "$BAK" "$ENVF"; exit 1
    fi
    step "restart apps"
    "$PD/current/deploy/production/prod.sh" apps || restore "RESTART FAILED"
    sleep 10
    $SUDO docker exec hatly-prod-backend-1 curl -fsS -m 5 http://127.0.0.1:3000/api/v1/health/ready >/dev/null 2>&1 || restore "BACKEND UNHEALTHY"
    expected=off; [ "$action" = push-on ] && expected=on
    actual="$($SUDO docker exec hatly-prod-backend-1 node -e 'const e=process.env; process.stdout.write(e.FCM_PROJECT_ID && e.FCM_CLIENT_EMAIL && e.FCM_PRIVATE_KEY ? "on" : "off")')"
    [ "$actual" = "$expected" ] || restore "PUSH MODE MISMATCH: the running backend did not load the requested setting"
    echo "PASS live backend phone push: $actual"
    "$PD/current/deploy/production/prod.sh" status
    ;;
  inspect)
    # Launch readiness (2026-11-29): READ-ONLY inventory of the host for the launch brief. Changes nothing, prints no secret values:
    # no env values, no passwords, no keys; IPv4 addresses are masked. Database / Redis output is names and counts only.
    mask() { sed -E 's/([0-9]{1,3}\.[0-9]{1,3}\.)[0-9]{1,3}\.[0-9]{1,3}/\1x.x/g'; }
    set +e +o pipefail  # an inventory: one empty or unavailable item must not stop the rest
    step "host"; uname -srm; . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"; uptime
    step "cpu / memory / swap"; nproc; free -h; $SUDO swapon --show 2>/dev/null || true
    step "disk space and inodes"; df -h -x tmpfs -x overlay -x devtmpfs 2>/dev/null; df -i / | tail -1
    step "load / memory pressure history (if sysstat is installed)"; command -v sar >/dev/null && sar -q 2>/dev/null | tail -5 || echo "sar not installed (no history)"
    step "docker compose projects"; $SUDO docker compose ls -a 2>/dev/null || true
    step "containers (name, image, status, published ports)"; $SUDO docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' | mask
    step "container resource use (one sample)"; $SUDO docker stats --no-stream --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}' 2>/dev/null
    step "volumes and their sizes"; $SUDO docker system df -v 2>/dev/null | sed -n '/^Local Volumes/,/^Build cache/p' | head -40
    step "container mounts (source -> destination)"
    for c in $($SUDO docker ps --format '{{.Names}}'); do
      echo "$c:"; $SUDO docker inspect -f '{{range .Mounts}}  {{.Type}} {{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}} -> {{.Destination}}{{"\n"}}{{end}}' "$c" | grep -v '^$'
    done
    step "networks"; $SUDO docker network ls --format '{{.Name}}\t{{.Driver}}'
    step "who listens on 80 / 443"; $SUDO ss -ltnp 2>/dev/null | grep -E ':(80|443) ' | mask || echo "unavailable"
    step "Caddy site blocks and upstreams (no secrets in Caddyfiles)"
    for c in $($SUDO docker ps --format '{{.Names}}' | grep -i caddy); do
      echo "-- $c"; $SUDO docker exec "$c" sh -c 'cat /etc/caddy/Caddyfile 2>/dev/null' | grep -nE '^[^#[:space:]].*\{|reverse_proxy|import|handle' | mask
    done
    for f in /etc/caddy/Caddyfile /opt/*/Caddyfile*; do [ -f "$f" ] && { echo "-- host file $f"; $SUDO grep -nE '^[^#[:space:]].*\{|reverse_proxy|import' "$f" | mask; }; done
    step "databases per PostgreSQL container (names, sizes, order/user counts)"
    for c in $($SUDO docker ps --format '{{.Names}}' | grep -i postgres); do
      echo "-- $c"
      $SUDO docker exec "$c" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select current_database(), pg_size_pretty(pg_database_size(current_database()))"' 2>/dev/null
      $SUDO docker exec "$c" sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select (select count(*) from orders) as orders, (select count(*) from users) as users, (select max(created_at) from orders) as last_order"' 2>/dev/null || echo "   (no Hatly tables)"
    done
    step "Redis containers (key counts only)"
    for c in $($SUDO docker ps --format '{{.Names}}' | grep -i redis); do echo "-- $c: $($SUDO docker exec "$c" sh -c 'redis-cli -a "${REDIS_PASSWORD:-}" --no-auth-warning dbsize 2>/dev/null || redis-cli dbsize' 2>/dev/null)"; done
    step "scheduled jobs (cron and systemd timers)"
    $SUDO crontab -l 2>/dev/null | grep -v '^#' | sed 's/^/root: /' || true
    crontab -l 2>/dev/null | grep -v '^#' | sed 's/^/ubuntu: /' || true
    ls /etc/cron.d 2>/dev/null | sed 's/^/cron.d: /'
    systemctl list-timers --all --no-pager 2>/dev/null | head -15
    step "backups (local)"; $SUDO ls -lh --time-style=+%FT%T "$PD/backups" 2>/dev/null | tail -8
    step "off-host backup tooling present?"; for t in rclone restic aws s3cmd borg; do command -v $t >/dev/null && echo "$t: installed" || echo "$t: not installed"; done
    step "staging / sales project"; ls -d /opt/hatly-staging 2>/dev/null && $SUDO ls /opt/hatly-staging | head -20 || echo "no /opt/hatly-staging"
    step "which backend answers each public hostname (release label of the answering container)"
    for h in api.hatly.dev api-sales.hatly.dev admin.hatly.dev sales.hatly.dev; do
      printf '%s  ' "$h"; curl -s -o /dev/null -w 'HTTP %{http_code}  ' -m 10 "https://$h/" || true
      curl -s -m 10 "https://$h/api/v1/health" | head -c 200 | tr -d '\n'; echo  # carries the answering release + environment
    done
    step "container image release labels"; $SUDO docker ps --format '{{.Names}}\t{{.Image}}' | grep -E 'backend|dashboard'
    step "current production release"; current
    ;;
  edge-move|edge-rollback)
    # Launch brief 2026-11-29 (owner approved): move ports 80/443 from the staging project's Caddy to its own `hatly-edge` project, so
    # staging / QA can be rebuilt without taking Production offline. Same sites, same certificates (existing volumes), same Cloudflare rule.
    # The former staging Caddy is only STOPPED (kept) — any failed check switches straight back to it. edge-rollback does that on demand.
    E="$PD/edge"; OLD=hatly-staging-caddy-1
    back() {
      echo "SWITCHING BACK to $OLD"
      (cd "$E" && $SUDO docker compose -f docker-compose.edge.yml down) || true
      $SUDO docker update --restart=unless-stopped "$OLD" >/dev/null && $SUDO docker start "$OLD"
      sleep 5; $SUDO docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}' | grep -i caddy
    }
    code() { curl -sk -o /dev/null -w '%{http_code}' -m 10 "$@" || true; }  # never aborts the script: a failed check must reach back()
    if [ "$action" = edge-rollback ]; then back; exit 0; fi
    step "preflight (nothing changes yet)"
    [ -f "$E/docker-compose.edge.yml" ] && [ -f "$E/Caddyfile.edge" ] || { echo "ABORT: edge files not uploaded"; exit 3; }
    live=/opt/hatly-staging/hatly/deploy/staging/Caddyfile.staging
    if ! diff <(sed -e 's#reverse_proxy backend:3000#reverse_proxy hatly-staging-backend-1:3000#' -e 's#reverse_proxy dashboard:3001#reverse_proxy hatly-staging-dashboard-1:3001#' "$live" | grep -v '^#') <(grep -v '^#' "$E/Caddyfile.edge"); then
      echo "ABORT: the live staging Caddyfile differs from the reviewed edge config"; exit 3
    fi
    echo "live Caddyfile = reviewed config (apart from the container-name upstreams)"
    $SUDO docker network inspect hatly-edge hatly-staging_internal >/dev/null && echo "networks: ok" || { echo "ABORT: networks missing"; exit 3; }
    $SUDO docker volume inspect hatly-staging_caddy_data hatly-staging_caddy_config >/dev/null && echo "certificate volumes: ok" || { echo "ABORT: volumes missing"; exit 3; }
    $SUDO docker run --rm -v "$E/Caddyfile.edge:/etc/caddy/Caddyfile:ro" -v hatly-staging_caddy_data:/data caddy:2-alpine \
      caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -3
    [ "${PIPESTATUS[0]}" = 0 ] || { echo "ABORT: edge config does not validate"; exit 3; }
    (cd "$E" && $SUDO docker compose -f docker-compose.edge.yml config -q) || { echo "ABORT: compose file invalid"; exit 3; }
    step "before: who answers"
    printf 'prod via Cloudflare %s · sales %s\n' "$(code https://api.hatly.dev/api/v1/health/ready)" "$(code https://api-sales.hatly.dev/api/v1/health)"
    step "switch (seconds of downtime)"
    $SUDO docker update --restart=no "$OLD" >/dev/null
    $SUDO docker stop "$OLD"
    if ! (cd "$E" && $SUDO docker compose -f docker-compose.edge.yml up -d); then back; exit 1; fi
    set +e  # from here every outcome must end in PASS or back()
    step "checks (up to 60 s)"
    ok=no
    for i in $(seq 1 12); do
      sleep 5
      a=$(code https://api.hatly.dev/api/v1/health/ready); d=$(code https://admin.hatly.dev/)
      sa=$(code https://api-sales.hatly.dev/api/v1/health); sd=$(code https://sales.hatly.dev/)
      l=$(code --resolve api.hatly.dev:443:127.0.0.1 https://api.hatly.dev/api/v1/health)
      echo "try $i: api $a · admin $d · api-sales $sa · sales $sd · direct-to-origin (must be 403, Cloudflare-only) $l"
      if [ "$a" = 200 ] && [[ "$d" =~ ^(200|307|308)$ ]] && [ "$sa" = 200 ] && [[ "$sd" =~ ^(200|307|308)$ ]] && [ "$l" = 403 ]; then ok=yes; break; fi
    done
    if [ "$ok" != yes ]; then back; echo "FAILED: switched back to the former edge"; exit 1; fi
    step "result"
    $SUDO docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}' | grep -i caddy | sed -E 's/([0-9]{1,3}\.[0-9]{1,3}\.)[0-9]{1,3}\.[0-9]{1,3}/\1x.x/g'
    $SUDO ss -ltnp 2>/dev/null | grep -E ':(80|443) ' | wc -l | sed 's/^/listeners on 80\/443: /'
    echo "PASS: hatly-edge owns 80/443; $OLD is stopped (kept for edge-rollback)"
    ;;
  rehearsal)
    # Launch brief §3.4: rehearse the production cleanup on a DISPOSABLE restore. Production is only READ (a fresh verified backup); the
    # restore and the cleanup run in a throw-away database `hatly_rehearsal` on the STAGING database server, which is dropped at the end.
    CUTOFF="$arg"; KEEP="${3:-}"
    [[ "$CUTOFF" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}(:[0-9]{2})?(\+|-)[0-9]{2}$ ]] || { echo "cutoff must look like 2026-11-30 23:59:59+02"; exit 2; }
    [[ -z "$KEEP" || "$KEEP" =~ ^[A-Z_]+:[0-9]{4}(,[A-Z_]+:[0-9]{4})*$ ]] || { echo "KEEP must be ROLE:last4,ROLE:last4,…"; exit 2; }
    SQL="$PD/incoming/reset-test-orders-and-drivers.sql"
    [ -s "$SQL" ] || { echo "the reviewed cleanup script was not uploaded"; exit 2; }
    SPG=hatly-staging-postgres-1; RDB=hatly_rehearsal
    rpsql() { $SUDO docker exec -i "$SPG" sh -c "psql -X -q -v ON_ERROR_STOP=1 -U \"\$POSTGRES_USER\" -d $RDB $*"; }
    step "1. fresh verified production backup (production is only read)"
    "$PD/current/deploy/production/prod.sh" backup
    dump="$(ls -1t "$PD"/backups/hatly-prod-*.dump | head -1)"
    echo "restore source: $(basename "$dump")  sha256 $(sha256sum "$dump" | cut -c1-16)…  $(du -h "$dump" | cut -f1)"
    step "2. disposable restore into $RDB on the staging database server"
    $SUDO docker exec "$SPG" sh -c "dropdb -U \"\$POSTGRES_USER\" --if-exists $RDB && createdb -U \"\$POSTGRES_USER\" $RDB"
    $SUDO docker exec -i "$SPG" sh -c "pg_restore -U \"\$POSTGRES_USER\" -d $RDB --no-owner --no-privileges --exit-on-error" < "$dump"
    echo "restored: $(rpsql -Atc "\"select (select count(*) from orders)||' orders, '||(select count(*) from users)||' users, '||(select count(*) from products)||' products'\"")"
    step "3. the cleanup, APPLIED to the disposable copy (cutoff $CUTOFF, keep list by role + last 4 digits)"
    $SUDO docker exec -i "$SPG" sh -c "psql -X -q -U \"\$POSTGRES_USER\" -d $RDB -v cutoff=\"'$CUTOFF'\" -v keep='$KEEP' -v apply=yes -f -" < "$SQL"
    step "4. safe retry: the same cleanup again must succeed and remove nothing more"
    $SUDO docker exec -i "$SPG" sh -c "psql -X -q -U \"\$POSTGRES_USER\" -d $RDB -v cutoff=\"'$CUTOFF'\" -v keep='$KEEP' -v apply=no -f -" < "$SQL" | sed -n '/== BEFORE ==/,/== LEDGER BEFORE/p'
    step "5. after: kept accounts can still sign in (active, not deleted), catalog and media references intact"
    rpsql -Atc "\"select role, '…'||right(phone,4), is_active, deleted_at is null from users where role in ('SUPER_ADMIN','DRIVER') and deleted_at is null order by 1,2\""
    rpsql -Atc "\"select 'product media rows: '||count(*)||', missing asset rows: '||count(*) filter (where not exists (select 1 from media_assets a where a.id = pm.media_asset_id)) from product_media pm\"" 2>/dev/null || true
    step "6. drop the disposable copy"
    $SUDO docker exec "$SPG" sh -c "dropdb -U \"\$POSTGRES_USER\" $RDB" && echo "dropped $RDB"
    rm -f "$SQL"
    ;;
  qa-refresh|qa-update)
    # Owner decision 2026-12-09: QA data is kept for testing and monitoring. `qa-update` (the default after each iteration) only rebuilds the
    # apps from this source and runs migrations on QA's own data; `qa-refresh` (only when the owner asks) also replaces it with Production.
    # Launch brief §2 / §3.2 (owner decision 2026-11-30: QA = the former Sales staging). Rebuilds QA from the pinned source of this request and
    # loads a fresh copy of Production into it, isolated: no SMS / push keys, push registrations and pending messages deleted, real store
    # and staff accounts masked. Production is only READ (a fresh verified backup + its uploads). The Sales data is snapshotted first.
    REL="$arg"; is_release "$REL" || { echo "bad release id"; exit 2; }
    S=/opt/hatly-staging; ENVF="$S/.env.staging"; QPG=hatly-staging-postgres-1; QRD=hatly-staging-redis-1
    step "0. guards (nothing changes yet)"
    $SUDO test -f "$ENVF" || { echo "ABORT: $ENVF missing"; exit 3; }
    for k in UNIFONIC_APP_SID UNIFONIC_SENDER_ID FCM_PRIVATE_KEY FCM_CLIENT_EMAIL WEB_PUSH_VAPID_PRIVATE_KEY; do
      if [ -n "$($SUDO sed -n "s/^$k=//p" "$ENVF" | head -1)" ]; then echo "ABORT: $k is set in the QA settings — QA must never reach real phones or browsers"; exit 3; fi
    done
    echo "QA settings carry no SMS / phone-push / browser-push keys"
    nenv="$($SUDO sed -n 's/^NODE_ENV=//p' "$ENVF" | head -1)"; [[ "$nenv" =~ ^(staging|development)$ ]] || { echo "ABORT: QA NODE_ENV is '$nenv'"; exit 3; }
    $SUDO sed -n 's/^DATABASE_URL=//p' "$ENVF" | grep -q '@postgres:' || { echo "ABORT: QA DATABASE_URL does not point at the QA database service"; exit 3; }
    echo "QA database target: the private QA postgres service; NODE_ENV=$nenv"
    [ -s "$S/incoming/$REL.tar.gz" ] || { echo "ABORT: source bundle not uploaded"; exit 3; }
    step "1. snapshot the current QA data (kept in $S/backups)"
    ts="$(date -u +%Y%m%dT%H%M%SZ)"; mkdir -p "$S/backups"
    $SUDO docker exec "$QPG" sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' < /dev/null > "$S/backups/sales-$ts.dump"
    [ -s "$S/backups/sales-$ts.dump" ] || { echo "ABORT: empty Sales dump"; exit 3; }
    HELPER="hatly-prod-backend:$(current)"
    $SUDO docker run --rm -v hatly-staging_uploads:/u:ro --entrypoint tar "$HELPER" czf - -C /u . > "$S/backups/sales-uploads-$ts.tar.gz"
    ls -l "$S/backups/sales-$ts.dump" "$S/backups/sales-uploads-$ts.tar.gz" | awk '{print $5, $9}'
    # Keep the 5 newest QA snapshots (each update takes one; ~50 MB with pictures).
    ls -1t "$S"/backups/sales-[0-9]*.dump 2>/dev/null | tail -n +6 | xargs -r rm -f
    ls -1t "$S"/backups/sales-uploads-*.tar.gz 2>/dev/null | tail -n +6 | xargs -r rm -f
    step "2. QA source $REL (verify + extract)"
    cd "$S"; mkdir -p releases
    echo "$(cut -d' ' -f1 "incoming/$REL.tar.gz.sha256")  incoming/$REL.tar.gz" | sha256sum -c -
    rm -rf "releases/$REL"; mkdir -m 755 "releases/$REL" && tar -xzf "incoming/$REL.tar.gz" -C "releases/$REL"
    Q="$S/releases/$REL/deploy/staging"; chmod 755 "$Q"/*.sh
    qdc() { $SUDO env STAGING_ENV_FILE="$ENVF" STAGING_RELEASE="$REL" docker compose -p hatly-staging --env-file "$ENVF" -f "$Q/docker-compose.staging.yml" "$@"; }
    step "3. build the QA images"
    qdc build backend dashboard 2>&1 | tail -4
    step "4. stop the QA apps (the database and Redis stay up)"
    qdc stop backend dashboard
    if [ "$action" = qa-refresh ]; then
    step "5. fresh verified Production backup (Production is only read) restored into QA"
    "$PD/current/deploy/production/prod.sh" backup
    dump="$(ls -1t "$PD"/backups/hatly-prod-*.dump | head -1)"; echo "source: $(basename "$dump")"
    $SUDO docker exec "$QPG" sh -c 'dropdb -U "$POSTGRES_USER" --if-exists "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
    $SUDO docker exec -i "$QPG" sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --no-privileges --exit-on-error' < "$dump"
    step "6. isolate QA (mask real people, remove every way to reach them)"
    $SUDO docker exec -i "$QPG" sh -c 'psql -X -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -' < "$Q/qa-isolate.sql"
    step "7. pictures: copy the Production uploads into QA"
    $SUDO docker run --rm -v hatly-prod_uploads:/from:ro -v hatly-staging_uploads:/to --entrypoint sh "$HELPER" -c 'find /to -mindepth 1 -delete && cp -a /from/. /to/ && echo "files in QA uploads: $(find /to -type f | wc -l)"'
    step "8. fresh QA queues and sessions"
    $SUDO docker exec "$QRD" sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning FLUSHALL'
    else
    step "5-8. QA data KEPT (qa-update): no Production copy, uploads, queues and sign-ins untouched"
    fi
    step "9. migrations (guarded to the QA database) and start"
    (cd "$Q" && $SUDO env STAGING_ENV_FILE="$ENVF" STAGING_RELEASE="$REL" ./staging.sh plan | tail -3)
    (cd "$Q" && $SUDO env STAGING_ENV_FILE="$ENVF" STAGING_RELEASE="$REL" ./staging.sh migrate | tail -3)
    qdc up -d backend dashboard
    step "10. verify (QA answers as QA; Production unchanged)"
    for i in $(seq 1 24); do sleep 5; h="$(curl -s -m 8 https://api-sales.hatly.dev/api/v1/health || true)"; case "$h" in *'"environment":"qa"'*) break;; esac; done
    echo "QA api: $h"
    printf 'QA dashboard %s · Production api %s · Production admin %s\n' "$(curl -s -o /dev/null -w '%{http_code}' -m 10 https://sales.hatly.dev/)" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 https://api.hatly.dev/api/v1/health/ready)" "$(curl -s -o /dev/null -w '%{http_code}' -m 10 https://admin.hatly.dev/)"
    case "$h" in *"\"release\":\"$REL\""*) [ "$action" = qa-refresh ] && echo "PASS: QA runs $REL with a fresh, isolated copy of Production" || echo "PASS: QA runs $REL on its own kept data";; *) echo "FAIL: QA is not answering as $REL"; exit 1;; esac
    rm -f "incoming/$REL.tar.gz" "incoming/$REL.tar.gz.sha256"
    ;;
  *) echo "unknown action $action"; exit 2;;
esac
