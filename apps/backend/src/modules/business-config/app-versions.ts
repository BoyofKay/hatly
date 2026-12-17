import { DataSource } from 'typeorm';

/**
 * Owner 2026-12-17: the newest version of each app, shown at the end of Admin → Reports for Production and QA.
 * Read from what the apps themselves report: the admin panel's release id (set by the deploy), and the newest app build that phones
 * reported in the last 60 days (push registration on every app start; customer orders too). Nothing is typed by hand.
 * The apps report a build number only ("68"), never a person: this is safe to show without sign-in.
 */
export interface AppBuildSeen { build: number; lastSeenAt: string }
export interface AppVersionsSnapshot {
  environment: string | null;
  adminRelease: string | null;
  customerAndroid: AppBuildSeen | null;
  customerIos: AppBuildSeen | null;
  driverAndroid: AppBuildSeen | null;
}

const CHANNELS = { customerAndroid: 'customer-android', customerIos: 'customer-ios', driverAndroid: 'driver-android' } as const;

export async function readAppVersions(ds: DataSource): Promise<AppVersionsSnapshot> {
  const rows: Array<{ channel: string; build: string; last_seen: Date }> = await ds.query(
    `WITH seen AS (
       SELECT client_app, last_seen_at AS at FROM device_tokens
        WHERE client_app IS NOT NULL AND last_seen_at > now() - interval '60 days' AND deleted_at IS NULL
       UNION ALL
       SELECT client_app, created_at AS at FROM orders
        WHERE client_app IS NOT NULL AND created_at > now() - interval '60 days'
     ), parsed AS (
       SELECT substring(client_app from '^([a-z]+-[a-z]+)/') AS channel, substring(client_app from '/(\\d{1,9})$')::bigint AS build, at FROM seen
     )
     SELECT DISTINCT ON (channel) channel, build, max(at) OVER (PARTITION BY channel, build) AS last_seen
       FROM parsed WHERE channel IS NOT NULL AND build IS NOT NULL
      ORDER BY channel, build DESC`,
  );
  const pick = (channel: string): AppBuildSeen | null => {
    const r = rows.find((x) => x.channel === channel);
    return r ? { build: Number(r.build), lastSeenAt: new Date(r.last_seen).toISOString() } : null;
  };
  return {
    environment: process.env.HATLY_ENVIRONMENT || null,
    adminRelease: process.env.HATLY_RELEASE || null,
    customerAndroid: pick(CHANNELS.customerAndroid),
    customerIos: pick(CHANNELS.customerIos),
    driverAndroid: pick(CHANNELS.driverAndroid),
  };
}

/** The other environment's public versions address: Production reads QA and QA reads Production; HATLY_PEER_API_URL overrides. */
export function peerApiUrl(): string | null {
  const own = process.env.HATLY_PEER_API_URL?.trim();
  if (own) return /^https:\/\/[a-z0-9.-]+(?::\d+)?\/[A-Za-z0-9/_-]*$/.test(own) ? own.replace(/\/+$/, '') : null;
  if (process.env.HATLY_ENVIRONMENT === 'production') return 'https://api-sales.hatly.dev/api/v1';
  if (process.env.HATLY_ENVIRONMENT === 'qa') return 'https://api.hatly.dev/api/v1';
  return null;
}

const seenOrNull = (v: any): AppBuildSeen | null =>
  v && Number.isInteger(v.build) && v.build > 0 && typeof v.lastSeenAt === 'string' && !Number.isNaN(Date.parse(v.lastSeenAt))
    ? { build: v.build, lastSeenAt: new Date(v.lastSeenAt).toISOString() }
    : null;
const textOrNull = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(v) ? v : null);

/** Reads the other environment's snapshot; null when it cannot be reached in 4 seconds or answers something unexpected. */
export async function readPeerAppVersions(url = peerApiUrl()): Promise<AppVersionsSnapshot | null> {
  if (!url) return null;
  try {
    const res = await fetch(`${url}/app-updates/versions`, { signal: AbortSignal.timeout(4000), headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    const d = ((await res.json()) as any)?.data;
    if (!d || typeof d !== 'object') return null;
    return {
      environment: textOrNull(d.environment),
      adminRelease: textOrNull(d.adminRelease),
      customerAndroid: seenOrNull(d.customerAndroid),
      customerIos: seenOrNull(d.customerIos),
      driverAndroid: seenOrNull(d.driverAndroid),
    };
  } catch {
    return null;
  }
}
