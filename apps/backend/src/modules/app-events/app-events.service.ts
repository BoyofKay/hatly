import { BadRequestException, Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';

/**
 * Customer app journey events (owner 2026-12-23, analytics plan phase 2, kept on Hatly's own server).
 *
 * The app sends batches of at most 50 events. Only the names below are accepted, and each may carry only its listed details: ids
 * (UUIDs), whole numbers or a short code from a fixed list. Anything else in an event is dropped, so no phone, address, name or
 * typed text can be stored. Unknown event names are ignored (an older server must not break a newer app). Times from the phone are
 * trusted only within 3 days back / 10 minutes ahead; otherwise the server's receive time is used. Events are analytics only: no
 * business rule reads them. Rows older than APP_EVENTS_RETENTION_DAYS (default 120) are deleted every 6 hours on the jobs worker.
 * Disk safety: at most APP_EVENTS_MAX_PER_HOUR (default 100,000) events are stored per hour across all phones (counted in Redis);
 * beyond that a batch is accepted but not stored, so a flood can never fill the disk. Normal use is a few thousand an hour.
 */
type Kind = 'uuid' | 'int' | 'code';
const P: Record<string, Kind> = {
  vendorBranchId: 'uuid', productId: 'uuid', sectorId: 'uuid', orderId: 'uuid', categoryId: 'uuid',
  quantity: 'int', feeMinor: 'int', subtotalMinor: 'int', results: 'int', position: 'int',
  service: 'code', source: 'code', method: 'code',
};
export const APP_EVENT_NAMES: Record<string, string[]> = {
  app_open: ['source'],
  screen_view: [],
  store_view: ['vendorBranchId', 'sectorId', 'source'],
  product_view: ['productId', 'vendorBranchId', 'source'],
  add_to_cart: ['productId', 'vendorBranchId', 'quantity'],
  search: ['results'],
  checkout_view: ['subtotalMinor'],
  delivery_fee_shown: ['feeMinor', 'subtotalMinor'],
  order_placed: ['orderId', 'method'],
  service_start: ['service'],
  sign_in: ['method'],
};
const CODE = /^[A-Za-z0-9_]{1,24}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCREEN = /^\/[A-Za-z0-9_\-/:]{0,59}$/;
const APP = /^(customer|driver)-[a-z]{2,12}\/\d{1,6}$/;
export const MAX_EVENTS = 50;

export interface CleanEvent { occurredAt: Date; sessionId: string; name: string; screen: string | null; props: Record<string, string | number> | null }

export function cleanEvents(body: unknown, now = new Date()): CleanEvent[] {
  const list = (body as { events?: unknown })?.events;
  if (!Array.isArray(list)) throw new BadRequestException({ message: 'events must be a list.', details: { code: 'INVALID_EVENTS' } });
  if (list.length > MAX_EVENTS) throw new BadRequestException({ message: `At most ${MAX_EVENTS} events per request.`, details: { code: 'TOO_MANY_EVENTS' } });
  const out: CleanEvent[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name : '';
    const allowed = APP_EVENT_NAMES[name];
    if (!allowed || typeof e.sessionId !== 'string' || !UUID.test(e.sessionId)) continue;
    let at = typeof e.at === 'string' ? new Date(e.at) : null;
    if (!at || Number.isNaN(at.getTime()) || at.getTime() < now.getTime() - 3 * 86_400_000 || at.getTime() > now.getTime() + 600_000) at = now;
    const screen = typeof e.screen === 'string' && SCREEN.test(e.screen) ? e.screen : null;
    let props: Record<string, string | number> | null = null;
    const src = e.props && typeof e.props === 'object' ? (e.props as Record<string, unknown>) : {};
    for (const k of allowed) {
      const v = src[k];
      const kind = P[k];
      const ok = kind === 'uuid' ? typeof v === 'string' && UUID.test(v)
        : kind === 'int' ? typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000_000
        : typeof v === 'string' && CODE.test(v);
      if (ok) (props ??= {})[k] = v as string | number;
    }
    out.push({ occurredAt: at, sessionId: e.sessionId.toLowerCase(), name, screen, props });
  }
  return out;
}

@Injectable()
export class AppEventsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AppEventsService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly ds: DataSource, @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis) {}

  maxPerHour(): number {
    const v = Number(process.env.APP_EVENTS_MAX_PER_HOUR ?? 100_000);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 100_000;
  }

  /** True when this batch still fits in the hour's cap. If Redis cannot be reached, events are stored (they are bounded per client). */
  private async withinHourlyCap(count: number): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const key = `app-events:hour:${new Date().toISOString().slice(0, 13)}`;
      const total = await this.redis.incrby(key, count);
      if (total === count) await this.redis.expire(key, 7200);
      return total <= this.maxPerHour();
    } catch {
      return true;
    }
  }

  onApplicationBootstrap(): void {
    if (process.env.JOBS_WORKER_ENABLED === 'false' || process.env.APP_EVENTS_PRUNE_INTERVAL_MS === '0') return;
    const run = () => void this.prune().catch((e) => this.logger.error(`App events prune failed: ${(e as Error).message}`));
    this.timer = setInterval(run, Number(process.env.APP_EVENTS_PRUNE_INTERVAL_MS ?? 6 * 3600_000));
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  retentionDays(): number {
    const d = Number(process.env.APP_EVENTS_RETENTION_DAYS ?? 120);
    return Number.isFinite(d) && d >= 30 ? Math.floor(d) : 120;
  }

  /** Stores a batch; returns how many were kept. `app` is the x-hatly-app header (kept only if it looks like one). */
  async record(body: unknown, customerId: string | null, appHeader: string | undefined): Promise<number> {
    const events = cleanEvents(body);
    if (events.length === 0) return 0;
    if (!(await this.withinHourlyCap(events.length))) {
      this.logger.warn('App events: hourly cap reached, batch not stored');
      return 0;
    }
    const app = appHeader && APP.test(appHeader.trim()) ? appHeader.trim() : null;
    const params: unknown[] = [];
    const rows = events.map((e) => {
      params.push(e.occurredAt, e.sessionId, customerId, app, e.name, e.screen, e.props ? JSON.stringify(e.props) : null);
      const b = params.length - 7;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}::jsonb)`;
    });
    await this.ds.query(`INSERT INTO app_events (occurred_at, session_id, customer_id, app, name, screen, props) VALUES ${rows.join(', ')}`, params);
    return events.length;
  }

  /** Deletes events past the retention window, in batches. */
  async prune(batch = 20_000, maxBatches = 50): Promise<number> {
    let total = 0;
    for (let i = 0; i < maxBatches; i++) {
      const res = await this.ds.query(
        `DELETE FROM app_events WHERE id IN (SELECT id FROM app_events WHERE occurred_at < now() - make_interval(days => $1::int) LIMIT $2)`,
        [this.retentionDays(), batch],
      );
      const n = Array.isArray(res) ? Number(res[1] ?? 0) : 0;
      total += n;
      if (n < batch) break;
    }
    return total;
  }
}
