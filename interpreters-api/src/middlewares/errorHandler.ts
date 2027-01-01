import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';
import { AppError } from '../lib/AppError.js';
import { formatSafeApiErrorLog, safeConflictFieldNames } from '../lib/safe-error-log.js';

/**
 * UNIFIED ERROR HANDLER MIDDLEWARE
 * ============================================================
 * Single point of error processing for the entire Express app.
 *
 * ORDER OF PRECEDENCE:
 *   1. Zod validation errors → 400 with field-level details
 *   2. AppError instances → custom statusCode with safe message
 *   3. Prisma known errors → mapped to HTTP semantics (409, 404, 400)
 *   4. Prisma validation errors → 400
 *   5. Prisma initialization errors → 503 (DB unreachable)
 *   6. JSON parse errors → 400
 *   7. Unknown errors → 500 with generic message (no stack leak)
 *
 * RULES:
 *   - NEVER send stack trace to client (logged internally only).
 *   - All responses follow { success, error: { type, message, details? } }.
 *   - Internal logging goes to console for Easypanel log viewer.
 * ============================================================
 */
export const globalErrorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {

  // Guard: if headers already sent, delegate to Express default handler
  if (res.headersSent) {
    return _next(err);
  }

  // ── 1. ZOD VALIDATION ERRORS ────────────────────────────
  if (err instanceof ZodError) {
    logInternal(req, 'VALIDATION_ERROR', 400);

    res.status(400).json({
      success: false,
      error: {
        type: 'VALIDATION_ERROR',
        message: 'Invalid input data',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
          code: issue.code,
        })),
      },
    });
    return;
  }

  // ── 2. APPLICATION ERRORS (AppError) ────────────────────
  if (err instanceof AppError) {
    logInternal(req, 'APPLICATION_ERROR', err.statusCode);

    res.status(err.statusCode).json({
      success: false,
      error: {
        type: err.statusCode >= 500 ? 'SERVER_ERROR' : 'APPLICATION_ERROR',
        message: err.statusCode >= 500 || !err.isOperational
          ? 'Internal Server Error'
          : err.message,
      },
    });
    return;
  }

  // ── 3. PRISMA KNOWN REQUEST ERRORS ──────────────────────
  // instanceof fails when multiple Prisma copies exist (monorepo nested deps).
  // Keep instanceof as primary check; add a fallback verifying name + code pattern
  // so Prisma-known errors are classified correctly regardless of which copy
  // instantiated them. This does not weaken classification: both name and code
  // pattern must match, and status mapping still depends on the exact code.
  const isPrismaKnownRequestError = (e: unknown): e is Prisma.PrismaClientKnownRequestError => {
    if (e instanceof Prisma.PrismaClientKnownRequestError) return true;
    // Fallback for monorepo with multiple Prisma copies (nested dependencies):
    // instanceof fails when the error was created by a different @prisma/client
    // copy than the one imported here. Require BOTH the Prisma error class name
    // AND a well-defined Prisma error code pattern so arbitrary objects are never
    // misclassified as Prisma errors. Status mapping still depends on the exact code.
    return (
      e != null &&
      typeof e === 'object' &&
      (e as { name?: string; code?: string }).name === 'PrismaClientKnownRequestError' &&
      /^P\d{4}$/.test((e as { code?: string }).code ?? '')
    );
  };

  if (isPrismaKnownRequestError(err)) {
    logInternal(req, 'PRISMA_REQUEST', err.code === 'P2002' ? 409 : err.code === 'P2025' ? 404 : 400);

    if (err.code === 'P2002') {
      res.status(409).json({
        success: false,
        error: {
          type: 'CONFLICT_ERROR',
          message: 'A record with this value already exists.',
          target: safeConflictFieldNames(err.meta?.target),
        },
      });
      return;
    }

    if (err.code === 'P2025') {
      res.status(404).json({
        success: false,
        error: {
          type: 'NOT_FOUND_ERROR',
          message: 'Record not found.',
        },
      });
      return;
    }

    res.status(400).json({
      success: false,
      error: {
        type: 'DATABASE_ERROR',
        message: 'Database request failed.',
        code: /^P\d{4}$/.test(err.code) ? err.code : 'PRISMA_ERROR',
      },
    });
    return;
  }

  // ── 4. PRISMA VALIDATION ERRORS ─────────────────────────
  // instanceof fails when multiple Prisma copies exist (monorepo nested deps).
  // Fallback requires both the Prisma error class name AND a well-defined code.
  const isPrismaValidationError = (e: unknown): e is Prisma.PrismaClientValidationError => {
    if (e instanceof Prisma.PrismaClientValidationError) return true;
    return (
      e != null &&
      typeof e === 'object' &&
      (e as { name?: string; code?: string }).name === 'PrismaClientValidationError' &&
      /^P\d{4}$/.test((e as { code?: string }).code ?? '')
    );
  };

  if (isPrismaValidationError(err)) {
    logInternal(req, 'PRISMA_VALIDATION', 400);

    res.status(400).json({
      success: false,
      error: {
        type: 'DATABASE_VALIDATION_ERROR',
        message: 'Invalid database query structure.',
      },
    });
    return;
  }

  // ── 5. PRISMA INITIALIZATION ERRORS ─────────────────────
  // Indicates the DB is unreachable or credentials are wrong.
  // instanceof fails when multiple Prisma copies exist (monorepo nested deps).
  // Fallback requires both the Prisma error class name AND a well-defined code.
  const isPrismaInitializationError = (e: unknown): e is Prisma.PrismaClientInitializationError => {
    if (e instanceof Prisma.PrismaClientInitializationError) return true;
    return (
      e != null &&
      typeof e === 'object' &&
      (e as { name?: string; code?: string }).name === 'PrismaClientInitializationError' &&
      /^P\d{4}$/.test((e as { code?: string }).code ?? '')
    );
  };

  if (isPrismaInitializationError(err)) {
    logInternal(req, 'PRISMA_INITIALIZATION', 503);

    res.status(503).json({
      success: false,
      error: {
        type: 'SERVICE_UNAVAILABLE',
        message: 'Database connection unavailable. Please try again later.',
      },
    });
    return;
  }

  // ── 6. JSON PARSE ERRORS ────────────────────────────────
  if (err && typeof err === 'object' && 'type' in err && err.type === 'entity.parse.failed') {
    res.status(400).json({
      success: false,
      error: {
        type: 'PARSE_ERROR',
        message: 'Invalid JSON payload.',
      },
    });
    return;
  }

  // ── 7. UNHANDLED / UNKNOWN ERRORS ───────────────────────
  logInternal(req, 'UNHANDLED_REQUEST_ERROR', 500);

  res.status(500).json({
    success: false,
    error: {
      type: 'SERVER_ERROR',
      message: 'Internal Server Error',
    },
  });
};


// ── Internal Logging (Easypanel Console) ──────────────────
function logInternal(req: Request, category: string, statusCode: number): void {
  // Safe operational diagnostics only. Do not add req.originalUrl, headers,
  // err.message, err.name or stack; none can be assumed free of secrets.
  console.error(formatSafeApiErrorLog(req.method, category, statusCode));
}
