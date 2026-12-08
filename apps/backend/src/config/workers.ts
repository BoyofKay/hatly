/** How many API copies to run in one container (BACKEND_WORKERS, 1–16). Anything missing or invalid means 1: today's behaviour. */
export function workerCount(raw: string | undefined = process.env.BACKEND_WORKERS): number {
  const n = Number(raw ?? 1);
  return Number.isInteger(n) && n >= 1 && n <= 16 ? n : 1;
}
