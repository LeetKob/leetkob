import express, { type NextFunction, type Request, type Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTERNAL_DETAIL, sendProblem } from './problem.ts';
import { submissionsRouter } from './submissions.ts';
import { loginRouter } from './auth.ts';
import { labsRouter } from './labs.ts';
import { submissionsReadRouter } from './submissions-read.ts';
import { reviewQueueRouter, type SampleRng } from './review-queue.ts';
import { humanGateRouter } from './human-gate.ts';
import { labsReadRouter } from './labs-read.ts';
import { appealsRouter } from './appeals.ts';
import { opsRouter } from './ops.ts';
import { log, newSpanId, newTraceId, recordSpan } from './obs.ts';
import { VERSION } from './version.ts';

export interface AppOptions {
  sampleRng?: SampleRng;
}

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
// The screens load only our own scripts and styles: student code shown on a page can never run.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp(db: DatabaseSync, options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  // No global body parser: each route reads its body only after it has checked who is calling,
  // so a caller who may not use a route learns nothing from its body rules (contract §3).

  // Every API request is one span and one structured log line (PA#5 criterion 3). The trace id is
  // returned in X-Trace-Id; a submission's job carries it into the worker (src/queue.ts).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const api = !req.path.startsWith('/ops') && !/\.[a-z0-9]+$/i.test(req.path) && req.path !== '/';
    if (!api) return next();
    const m = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/.exec(req.get('traceparent') ?? '');
    const trace = { traceId: m?.[1] ?? newTraceId(), spanId: newSpanId() };
    res.locals.trace = trace;
    res.set('X-Trace-Id', trace.traceId);
    const start = Date.now();
    res.on('finish', () => {
      const route = (req.route?.path as string | undefined) ?? req.path.replace(/\/\d+/g, '/:id');
      const submissionId = (res.locals.submissionId as number | undefined) ?? null;
      const durationMs = Date.now() - start;
      recordSpan({
        ...trace,
        name: 'http',
        startMs: start,
        durationMs,
        status: res.statusCode >= 500 ? 'error' : 'ok',
        submissionId,
        attrs: { method: req.method, route, status: res.statusCode },
      });
      if (req.path !== '/health') {
        log(res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info', 'http request', {
          traceId: trace.traceId,
          submissionId,
          method: req.method,
          route,
          status: res.statusCode,
          durationMs,
        });
      }
    });
    next();
  });

  app.get('/version', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(VERSION);
  });

  app.get('/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });

  app.use(submissionsRouter(db));
  app.use(loginRouter(db));
  app.use(labsRouter(db));
  app.use(submissionsReadRouter(db));
  app.use(reviewQueueRouter(db, options.sampleRng));
  app.use(humanGateRouter(db, options.sampleRng));
  app.use(labsReadRouter(db));
  app.use(appealsRouter(db));
  app.use(opsRouter(db));
  app.use(
    express.static(PUBLIC, {
      setHeaders: (res) => res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' }),
    }),
  );

  app.use((req: Request, res: Response) => {
    sendProblem(res, 'not-found', `No endpoint for ${req.method} ${req.path}`);
  });

  // Anything a route did not handle is our fault.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    log('error', 'unhandled error', {
      traceId: (res.locals.trace as { traceId: string } | undefined)?.traceId ?? null,
      error: (err as Error)?.name ?? 'Error',
      stack: (err as Error)?.stack?.split('\n').slice(0, 6).join(' | '),
    }); // the stack goes to the log, never to the client
    sendProblem(res, 'internal', INTERNAL_DETAIL);
  });

  return app;
}
