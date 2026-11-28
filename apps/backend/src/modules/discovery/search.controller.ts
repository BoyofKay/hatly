import { Controller, Get, Inject, Optional, Query } from '@nestjs/common';
import { createHash } from 'crypto';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis/redis.constants';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { SearchService } from './search.service';
import { SearchQueryDto } from './dto/search-query.dto';
import { RateLimitPolicies, Throttled } from '../../common/throttling/rate-limit-policies';

/**
 * Customer Search. Public — CONFIRMED, matches the existing
 * public discovery/catalog browsing convention exactly (same
 * @Public() decorator already used by `GET vendors` and
 * `GET vendor-branches/:branchId/products`) — no new authentication
 * requirement introduced.
 */
@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(
    private readonly searchService: SearchService,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  /**
   * Owner decision 2026-11-28: identical searches are answered from a shared 60-second cache (SEARCH_CACHE_SECONDS; 0 = off, and off
   * in tests). A product changed in the last minute may still show in results; it can never be ordered on stale data — the cart and
   * checkout always re-check. A cache failure simply falls through to the live search.
   */
  private cacheSeconds(): number {
    const raw = process.env.SEARCH_CACHE_SECONDS ?? (process.env.NODE_ENV === 'test' ? '0' : '60');
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(600, Math.floor(n)) : 0;
  }

  @Public()
  @Throttled(RateLimitPolicies.search)
  @Get()
  async search(@Query() query: SearchQueryDto) {
    const ttl = this.cacheSeconds();
    const round = (n?: number) => (n == null ? null : Math.round(Number(n) * 1000) / 1000); // ~100 m: nearby customers share entries
    const key = ttl && this.redis
      ? 'search:v1:' + createHash('sha1').update(JSON.stringify([String(query.q ?? '').trim().toLowerCase(), round(query.latitude), round(query.longitude), query.vendorPage ?? null, query.vendorLimit ?? null, query.productPage ?? null, query.productLimit ?? null])).digest('hex')
      : null;
    if (key) {
      const hit = await this.redis!.get(key).catch(() => null);
      if (hit) return { data: JSON.parse(hit) };
    }
    const result = await this.searchService.search({
      q: query.q,
      latitude: query.latitude,
      longitude: query.longitude,
      vendorPage: query.vendorPage,
      vendorLimit: query.vendorLimit,
      productPage: query.productPage,
      productLimit: query.productLimit,
    });
    if (key) await this.redis!.set(key, JSON.stringify(result), 'EX', ttl).catch(() => undefined);
    return { data: result };
  }
}
