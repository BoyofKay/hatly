import { createHash } from 'crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { normalizeCorrelationId } from './correlation-id';
import { RequestContextService } from './request-context.service';

/**
 * The single point where a request's correlation id is decided and the
 * request context is established — runs before every guard,
 * interceptor, pipe, and controller (Nest/Express middleware executes
 * first in the pipeline), so the context is available even for
 * requests that are rejected by JwtAuthGuard/PermissionsGuard or fail
 * validation. Sets the `x-correlation-id` response header exactly
 * once, here, so every response — success, validation failure, auth
 * failure, or unexpected error — carries it without any downstream
 * code (LoggingInterceptor, HttpExceptionFilter) needing to duplicate
 * that responsibility.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(private readonly requestContextService: RequestContextService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const correlationId = normalizeCorrelationId(req.headers['x-correlation-id']);
    res.setHeader('x-correlation-id', correlationId);

    const context = {
      correlationId,
      method: req.method,
      path: req.originalUrl ?? req.url,
      deviceHash: deviceHashOf(req.headers['x-hatly-device']),
      clientIp: req.ip ?? null,
    };

    this.requestContextService.run(context, () => next());
  }
}

/**
 * The device id the Hatly apps send (Android's per-app device id; an install id elsewhere). Only a hash is kept: it is used to stop
 * one phone collecting "new customer" deals with several accounts, never to identify a person.
 */
export function deviceHashOf(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== 'string') return null;
  const id = v.trim();
  if (id.length < 8 || id.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(id)) return null;
  return createHash('sha256').update(`hatly-device:${id}`).digest('hex');
}
