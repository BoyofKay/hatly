import { clusterApi, workerCount } from './workers';

describe('workerCount', () => {
  it('defaults to one copy', () => {
    expect(workerCount(undefined)).toBe(1);
    expect(workerCount('')).toBe(1);
  });
  it('accepts 1–16', () => {
    expect(workerCount('3')).toBe(3);
    expect(workerCount('16')).toBe(16);
  });
  it('falls back to one copy for anything invalid', () => {
    for (const v of ['0', '-2', '2.5', 'four', '17']) expect(workerCount(v)).toBe(1);
  });
});

describe('clusterApi', () => {
  it('is the real cluster object (it can fork and knows whether this is the primary)', () => {
    const cluster = clusterApi();
    expect(typeof cluster.fork).toBe('function');
    expect(typeof cluster.on).toBe('function');
    expect(typeof cluster.isPrimary).toBe('boolean');
  });
});
