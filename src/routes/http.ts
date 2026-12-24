import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { config } from '../config.js';
import { AppError } from '../errors.js';
import { userForToken } from '../domain/users.js';
import type { User } from '../domain/types.js';

export interface Auth { user: User; token: string }
export const COOKIE = 'twiggy_session';
export const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure: config.secureCookies, path: '/' };

export const bearer = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
const cookie = (req: Request) => req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/** The user always comes from the token, never from the request body. That is what keeps users apart. */
export function requireAuth(req: Request): Auth {
  const token = bearer(req) ?? cookie(req);
  const user = token && userForToken(token);
  if (!token || !user) throw new AppError('UNAUTHENTICATED', 'Log in to continue.', {}, 401);
  return { user, token };
}

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new AppError('BAD_INPUT', `${issue.path.join('.') || 'body'}: ${issue.message}`);
}

const windows = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(key: string, max: number, seconds: number) {
  const now = Date.now();
  if (windows.size > 10_000) for (const [k, w] of windows) if (w.resetAt < now) windows.delete(k);
  const current = windows.get(key);
  const window = current && current.resetAt > now ? current : { count: 0, resetAt: now + seconds * 1000 };
  windows.set(key, window);
  if (++window.count > max) throw new AppError('RATE_LIMITED', 'Too many requests. Wait a minute and try again.', {}, 429);
}

export function openSse(res: Response) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 20_000);
  res.on('close', () => clearInterval(heartbeat));
  return (event: unknown) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`); };
}

export const errorBody = (error: unknown) => {
  const known = error instanceof AppError ? error : new AppError('INTERNAL', 'Something went wrong. Try again.', {}, 500);
  if (known.status === 500) console.error(error);
  return { status: known.status, body: { error: { code: known.code, message: known.message, ...known.details } } };
};
export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  if ((error as { type?: string }).type === 'entity.parse.failed') error = new AppError('BAD_INPUT', 'The body is not valid JSON.');
  const { status, body } = errorBody(error);
  res.status(status).json(body);
}
