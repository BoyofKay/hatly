import { SearchController } from './search.controller';

/** Owner decision 2026-11-28: identical searches share a 60-second cache; a cache failure never breaks search. */
describe('SearchController — 60-second search cache', () => {
  const OLD = process.env.SEARCH_CACHE_SECONDS;
  afterEach(() => {
    if (OLD === undefined) delete process.env.SEARCH_CACHE_SECONDS;
    else process.env.SEARCH_CACHE_SECONDS = OLD;
  });

  const fakeRedis = () => {
    const store = new Map<string, string>();
    return { store, get: jest.fn(async (k: string) => store.get(k) ?? null), set: jest.fn(async (k: string, v: string) => void store.set(k, v)) };
  };

  it('the second identical search is answered from the cache (60 s), a different one is not', async () => {
    process.env.SEARCH_CACHE_SECONDS = '60';
    const redis = fakeRedis();
    const service = { search: jest.fn(async (p: any) => ({ q: p.q })) };
    const c = new SearchController(service as any, redis as any);
    await c.search({ q: 'احمد' } as any);
    const second = await c.search({ q: 'احمد' } as any);
    expect(service.search).toHaveBeenCalledTimes(1);
    expect(second).toEqual({ data: { q: 'احمد' } });
    expect(redis.set).toHaveBeenCalledWith(expect.stringMatching(/^search:v1:/), expect.any(String), 'EX', 60);
    await c.search({ q: 'بنادول' } as any);
    expect(service.search).toHaveBeenCalledTimes(2);
  });

  it('a broken cache falls through to the live search', async () => {
    process.env.SEARCH_CACHE_SECONDS = '60';
    const redis = { get: jest.fn(async () => { throw new Error('down'); }), set: jest.fn(async () => { throw new Error('down'); }) };
    const service = { search: jest.fn(async () => ({ ok: true })) };
    const c = new SearchController(service as any, redis as any);
    await expect(c.search({ q: 'x y' } as any)).resolves.toEqual({ data: { ok: true } });
  });

  it('SEARCH_CACHE_SECONDS=0 turns it off', async () => {
    process.env.SEARCH_CACHE_SECONDS = '0';
    const redis = fakeRedis();
    const service = { search: jest.fn(async () => ({})) };
    const c = new SearchController(service as any, redis as any);
    await c.search({ q: 'abc' } as any);
    await c.search({ q: 'abc' } as any);
    expect(service.search).toHaveBeenCalledTimes(2);
    expect(redis.get).not.toHaveBeenCalled();
  });
});
