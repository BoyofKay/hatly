import { CanActivate, ExecutionContext, HttpException, Injectable } from '@nestjs/common';
import { BusinessConfigService, CustomerAppPlatform } from './business-config.service';

/** `x-hatly-app: customer-ios/51` — sent by the customer app from build 52 (owner 2026-12-11). */
const HEADER = /^customer-(android|ios)\/(\d{1,10})$/;

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
/**
 * Owner decision 2026-12-11 (Option A): a switched-off app can still FINISH orders already placed — see them, answer the price and
 * item questions, pay by transfer, cancel, rate, get their notifications, and keep its sign-in fresh. Everything that starts something
 * new (cart, checkout quote, POST /orders, the Wasaly consent for a new order, browsing) stays blocked. Paths are without the API prefix.
 */
const FINISH_EXISTING_ORDERS: ReadonlyArray<{ methods: ReadonlySet<string> | null; path: RegExp }> = [
  { methods: new Set(['GET']), path: /^orders$/ },
  // Exact calls only: a future order action (e.g. "reorder") stays blocked until someone decides otherwise.
  { methods: new Set(['GET']), path: new RegExp(`^orders/${UUID}(?:/(?:tracking|rating-state|item-unavailability))?$`) },
  { methods: new Set(['POST']), path: new RegExp(`^orders/${UUID}/(?:cancel|price/(?:accept|decline)|item-unavailability/${UUID}/respond)$`) },
  { methods: new Set(['GET']), path: /^payments\/manual-transfer\/config$/ },
  { methods: new Set(['POST']), path: new RegExp(`^payments/manual-transfer/orders/${UUID}/(?:claim|payment-method|send-rest|rest-as-cash)$`) },
  // The transfer receipt / item-answer photo is uploaded first, then attached to the existing order.
  { methods: new Set(['POST']), path: /^uploads(?:\/audio)?$/ },
  { methods: new Set(['POST']), path: /^ratings\/(?:vendor|product)$/ },
  { methods: new Set(['POST']), path: /^auth\/(?:refresh|logout|customer\/logout-all)$/ },
  { methods: null, path: /^customer\/(?:device-token|notifications(?:\/[A-Za-z0-9-]+)*)$/ },
];

/** True when a blocked app may still make this call (Option A). Exported for tests. */
export function isFinishExistingOrderCall(method: string, path: string): boolean {
  const bare = path.replace(/^\/(?:api\/v\d+\/)?/, '').replace(/\/+$/, '');
  const m = method.toUpperCase();
  return FINISH_EXISTING_ORDERS.some((r) => (r.methods === null || r.methods.has(m)) && r.path.test(bare));
}

/** Codes the customer app recognises (core/update/app_status.dart). */
export const APP_BLOCK_CODES = {
  MAINTENANCE: 'APP_MAINTENANCE',
  UPDATE_REQUIRED: 'APP_UPDATE_REQUIRED',
  MIGRATION_REQUIRED: 'APP_MIGRATION_REQUIRED',
  REVOKED: 'APP_REVOKED',
} as const;

/**
 * Owner 2026-12-11 (IOS_RELEASE_TRACK.md §C): refuses every request from a customer app channel that has been put under
 * maintenance, moved to a replacement app, revoked, or below its minimum build (set only by the operations command
 * `ACTION=app-status`, run by the engineering agent on the owner's request — owner decision 2026-12-11, not from Admin) — on the server, not only in the app, so signed-in
 * sessions of that app stop working too — except the calls that finish orders already placed (Option A, above). The app's own status call (/app-updates/…) and health checks always pass, so a blocked app
 * can still show why. Requests without the header (the admin panel, store staff, the driver app, and customer apps older than this
 * change) are never affected — that is deliberate: the admin panel can never lock itself out, and older Android apps keep working
 * until a minimum build is set for them.
 *
 * LIMIT (documented, not hidden): the header is sent by the app, so a modified app can leave it out or change it. This switch stops
 * genuine copies of an app; it is not proof of which app is calling (that needs App Attest / Play Integrity, post-launch). Every
 * price, wallet, refund and order rule is enforced on the server regardless of which app calls.
 */
@Injectable()
export class CustomerAppChannelGuard implements CanActivate {
  constructor(private readonly config: BusinessConfigService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<{ headers: Record<string, unknown>; method?: string; originalUrl?: string; url?: string }>();
    const raw = req.headers?.['x-hatly-app'];
    if (typeof raw !== 'string') return true;
    const m = HEADER.exec(raw.trim());
    if (!m) return true;
    const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
    // Anchored to the API prefix (api/v1 by default), so no other route can borrow the bypass.
    if (/^\/(?:api\/v\d+\/)?(?:app-updates\/|health(?:\/|$))/.test(path)) return true;
    const platform = m[1] as CustomerAppPlatform;
    const build = Number(m[2]);
    const policy = await this.config.getCustomerAppChannelPolicy(platform);
    let code: string | null = null;
    if (policy.status === 'REVOKED') code = APP_BLOCK_CODES.REVOKED;
    else if (policy.status === 'MIGRATION_REQUIRED') code = APP_BLOCK_CODES.MIGRATION_REQUIRED;
    else if (policy.status === 'MAINTENANCE') code = APP_BLOCK_CODES.MAINTENANCE;
    else if (policy.minBuild !== null && build < policy.minBuild) code = APP_BLOCK_CODES.UPDATE_REQUIRED;
    if (!code) return true;
    if (isFinishExistingOrderCall(req.method ?? 'GET', path)) return true;
    // 426 Upgrade Required for "install another version / app"; 503 for maintenance. The body carries no customer data.
    throw new HttpException(
      { message: 'This version of the Hatly app cannot be used right now.', details: { code, platform } },
      code === APP_BLOCK_CODES.MAINTENANCE ? 503 : 426,
    );
  }
}
