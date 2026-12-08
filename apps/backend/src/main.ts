import 'reflect-metadata';

import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { configureApp } from './app.setup';
import { clusterApi, workerCount } from './config/workers';
import { collectEnvIssues, ConfigurationError } from './config/env.validation';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  // `docker stop` / a rolling deploy sends SIGTERM. Without this Node dies on the signal (exit 143): in-flight requests are cut and the
  // lifecycle hooks that close Redis, the throttler store and wait for the dispatch sweep (OnApplicationShutdown/OnModuleDestroy)
  // never run. Deliberately here and not in `configureApp`, which the test harnesses call once per app instance.
  app.enableShutdownHooks();

  // Non-fatal configuration findings (e.g. an acknowledged missing SMS provider, TRUST_PROXY unset). Messages never contain secrets.
  const logger = new Logger('Config');
  for (const warning of collectEnvIssues(process.env).warnings) logger.warn(warning);

  const port = app.get(ConfigService).get<number>('port')!;
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Hatly backend listening on port ${port}`);
}

/**
 * BACKEND_WORKERS (default 1) runs that many copies of the API in this container, sharing one port: Node hands each new connection to
 * the next copy, so one busy copy no longer holds every request back (the 2026-12-08 load test found one copy = one CPU core was the
 * limit). Every timed job is already safe to run in several copies (Redis/advisory locks or FOR UPDATE SKIP LOCKED). The primary only
 * supervises: it restarts a copy that crashes and passes `docker stop` (SIGTERM) on so each copy shuts down cleanly.
 */
function supervise(workers: number): void {
  const log = new Logger('Workers');
  let stopping = false;
  for (let i = 0; i < workers; i++) cluster.fork();
  cluster.on('exit', (worker, code, signal) => {
    if (stopping) {
      if (Object.keys(cluster.workers ?? {}).length === 0) process.exit(0);
      return;
    }
    log.error(`API copy ${worker.process.pid} stopped (${signal ?? code}); starting a replacement`);
    // A copy that cannot start at all (bad configuration) must fail the container, not restart forever.
    if (code === 1 && !signal && Date.now() - startedAt < 60_000) process.exit(1);
    cluster.fork();
  });
  const stop = (sig: NodeJS.Signals) => {
    stopping = true;
    for (const w of Object.values(cluster.workers ?? {})) w?.process.kill(sig);
    setTimeout(() => process.exit(0), 25_000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  log.log(`Running ${workers} API copies`);
}

const cluster = clusterApi();
const startedAt = Date.now();
const workers = workerCount();
if (workers > 1 && cluster.isPrimary) supervise(workers);
else bootstrap().catch((error: unknown) => {
  // A configuration error is a clear, secret-free operator message — print it without a stack and exit non-zero so the process
  // manager marks the deploy as failed. Anything else keeps its full diagnostic.
  if (error instanceof ConfigurationError) {
    // eslint-disable-next-line no-console
    console.error(error.message);
  } else {
    // eslint-disable-next-line no-console
    console.error('Hatly backend failed to start:', error);
  }
  process.exit(1);
});
