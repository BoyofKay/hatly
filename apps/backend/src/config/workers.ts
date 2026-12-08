import * as clusterModule from 'node:cluster';
import type { Cluster } from 'node:cluster';

/** How many API copies to run in one container (BACKEND_WORKERS, 1–16). Anything missing or invalid means 1: today's behaviour. */
export function workerCount(raw: string | undefined = process.env.BACKEND_WORKERS): number {
  const n = Number(raw ?? 1);
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : 1;
}

/**
 * The Node cluster API. The project compiles without esModuleInterop: at run time `node:cluster` is the cluster object itself, not
 * `{ default }` — the first multi-copy version read `.default` and crashed on start whenever BACKEND_WORKERS > 1 (QA, 2026-12-08).
 */
export function clusterApi(): Cluster {
  return ((clusterModule as unknown as { default?: Cluster }).default ?? clusterModule) as unknown as Cluster;
}
