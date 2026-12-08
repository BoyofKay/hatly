import { OperationsBoardService } from './operations-board.service';

const s = (id: string) => [{ id: `drv-${id}`, name: 'D', active: 0, capacity: 1 }];

function fakeRedis(store = new Map<string, string>(), fail = false) {
  return {
    store,
    mget: jest.fn(async (...keys: string[]) => { if (fail) throw new Error('down'); return keys.map((k) => store.get(k) ?? null); }),
    multi: jest.fn(() => {
      const ops: Array<[string, string]> = [];
      const m = { set: (k: string, v: string) => { ops.push([k, v]); return m; }, exec: async () => { if (fail) throw new Error('down'); for (const [k, v] of ops) store.set(k, v); return []; } };
      return m;
    }),
  };
}

describe('Operations board driver suggestions (shared for 10 s)', () => {
  it('ranks each waiting order once, then serves the shared copy', async () => {
    const dispatch = { suggestDrivers: jest.fn(async (id: string) => s(id)) };
    const redis = fakeRedis();
    const board = new OperationsBoardService({} as any, dispatch as any, redis as any);
    const first = await board.suggestionsFor(['a', 'b', 'c', 'd', 'e']);
    expect(dispatch.suggestDrivers).toHaveBeenCalledTimes(5);
    expect(first.get('c')).toEqual(s('c'));
    const second = await board.suggestionsFor(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(dispatch.suggestDrivers).toHaveBeenCalledTimes(6); // only the new order is ranked
    expect(second.get('a')).toEqual(s('a'));
    expect(second.get('f')).toEqual(s('f'));
  });

  it('still answers when Redis is down, and a failed ranking is an empty list', async () => {
    const dispatch = { suggestDrivers: jest.fn(async (id: string) => { if (id === 'x') throw new Error('boom'); return s(id); }) };
    const board = new OperationsBoardService({} as any, dispatch as any, fakeRedis(new Map(), true) as any);
    const out = await board.suggestionsFor(['x', 'y']);
    expect(out.get('x')).toEqual([]);
    expect(out.get('y')).toEqual(s('y'));
  });

  it('works without Redis at all', async () => {
    const dispatch = { suggestDrivers: jest.fn(async (id: string) => s(id)) };
    const board = new OperationsBoardService({} as any, dispatch as any);
    expect((await board.suggestionsFor(['a'])).get('a')).toEqual(s('a'));
    expect(await board.suggestionsFor([])).toEqual(new Map());
  });
});
