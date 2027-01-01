// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { AppError } from '../../../interpreters-api/src/lib/AppError';
import { globalErrorHandler } from '../../../interpreters-api/src/middlewares/errorHandler';
import {
  formatSafeApiErrorLog,
  safeConflictFieldNames,
} from '../../../interpreters-api/src/lib/safe-error-log';

const secret = 'SYNTHETIC_PRIVATE_TOKEN';
const request = {
  method: 'GET',
  originalUrl: '/api/v1/users?token=SYNTHETIC_PRIVATE_TOKEN',
  url: '/api/v1/users?password=SYNTHETIC_PRIVATE_TOKEN',
};

function responseMock() {
  const response = {
    headersSent: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  return response;
}

function prismaKnownError(code: string, meta?: unknown): Error {
  const error = new Error('Prisma known request error');
  error.name = 'PrismaClientKnownRequestError';
  (error as { code?: string; meta?: unknown }).code = code;
  (error as { code?: string; meta?: unknown }).meta = meta;
  return error;
}

function prismaValidationError(code: string): Error {
  const error = new Error('Prisma validation error');
  error.name = 'PrismaClientValidationError';
  (error as { code?: string }).code = code;
  return error;
}

function prismaInitializationError(code: string): Error {
  const error = new Error('Prisma initialization error');
  error.name = 'PrismaClientInitializationError';
  (error as { code?: string }).code = code;
  return error;
}

describe('Express backend never logs secret-bearing exception data', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('emits allowlisted HTTP method/category/status only, without URL or token', () => {
    const event = formatSafeApiErrorLog(
      'Bearer SYNTHETIC_PRIVATE_TOKEN',
      'APP_ERROR SYNTHETIC_PRIVATE_TOKEN',
      400,
    );
    const parsed = JSON.parse(event);
    expect(parsed).toMatchObject({
      category: 'UNCLASSIFIED_ERROR', method: 'OTHER', statusCode: 400,
    });
    expect(JSON.stringify(parsed)).not.toContain(secret);
    expect(Object.keys(parsed).sort()).toEqual(
      ['category', 'method', 'statusCode', 'timestamp'].sort(),
    );
  });

  it('masks messages from non-operational 5xx AppError responses and logs', () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = responseMock();
    const error = AppError.internal('postgresql://admin:SYNTHETIC_PRIVATE_TOKEN@db.internal/app');
    error.name = 'Bearer SYNTHETIC_PRIVATE_TOKEN';
    globalErrorHandler(error, request as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: { type: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
    expect(logs).toHaveBeenCalledOnce();
    expect(JSON.stringify(logs.mock.calls)).not.toMatch(/SYNTHETIC_PRIVATE_TOKEN|db\.internal/);
    expect(JSON.parse(String(logs.mock.calls[0][0]))).toMatchObject({
      category: 'APPLICATION_ERROR', method: 'GET', statusCode: 500,
    });
  });

  it('also hides messages on 503 AppError incorrectly marked operational', () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = responseMock();
    globalErrorHandler(
      new AppError('Bearer SYNTHETIC_PRIVATE_TOKEN', 503, true),
      request as never, res as never, vi.fn(),
    );
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: { type: 'SERVER_ERROR', message: 'Internal Server Error' },
    });
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
  });

  it('retains reviewed operational 4xx text, but not request query parameters', () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = responseMock();
    globalErrorHandler(AppError.conflict('Already exists'), request as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: { type: 'APPLICATION_ERROR', message: 'Already exists' },
    });
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
  });

  it('handles arbitrary and null failures generically without stringifying them', () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = responseMock();
    const failure = new Error('postgresql://admin:SYNTHETIC_PRIVATE_TOKEN@private-db');
    failure.name = 'SYNTHETIC_PRIVATE_TOKEN';
    globalErrorHandler(failure, request as never, res as never, vi.fn());
    globalErrorHandler(null, request as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    expect(logs).toHaveBeenCalledTimes(2);
  });

  describe('Prisma known request error classification', () => {
    it('P2002 authentic error → HTTP 409', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = prismaKnownError('P2002', { target: ['email'] });
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          type: 'CONFLICT_ERROR',
          message: 'A record with this value already exists.',
          target: ['email'],
        },
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('P2025 authentic error → HTTP 404', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = prismaKnownError('P2025', { target: ['id'] });
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          type: 'NOT_FOUND_ERROR',
          message: 'Record not found.',
        },
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('arbitrary object with code P2002 but no Prisma name → HTTP 500 (not misclassified)', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = Object.assign(
        new Error('postgresql://admin:SYNTHETIC_PRIVATE_TOKEN@db.invalid'),
        { code: 'P2002', meta: { target: ['email'] } },
      );
      // No name property → should NOT be classified as PrismaKnownRequestError
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: { type: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('generic error with matching code but wrong name → HTTP 500', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = Object.assign(
        new Error('Something went wrong'),
        { name: 'DatabaseError', code: 'P2002' },
      );
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('Prisma initialization error → HTTP 503', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = prismaInitializationError('P1001');
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({
        success: false,
        error: {
          type: 'SERVICE_UNAVAILABLE',
          message: 'Database connection unavailable. Please try again later.',
        },
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('Prisma validation error → HTTP 400', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = prismaValidationError('P2000');
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('malformed meta.target does not leak secrets', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = prismaKnownError('P2002', {
        target: ['email', `Bearer ${secret}`],
      });
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(JSON.stringify(res.json.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('unknown error → HTTP 500 without leaking secrets', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      const error = new Error(`postgresql://admin:${secret}@private-db`);
      error.name = secret;
      globalErrorHandler(error, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(res.json.mock.calls)).not.toContain(secret);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('null error → HTTP 500 without crashing', () => {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const res = responseMock();
      globalErrorHandler(null, request as never, res as never, vi.fn());
      expect(res.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });

    it('does not log process stacks, exception names, query strings or raw messages', () => {
      const source = readFileSync('interpreters-api/src/server.ts', 'utf8');
      const prisma = readFileSync('interpreters-api/src/lib/prisma.ts', 'utf8');
      expect(source).not.toContain('err.stack');
      expect(source).not.toContain('reason.stack');
      expect(source).not.toContain('reason instanceof Error ? reason.stack');
      expect(source).not.toContain("Server failed to start:', err");
      expect(prisma).not.toContain('err instanceof Error ? err.name');
      expect(prisma).toContain('log: [],');
      expect(prisma).not.toContain("['query', 'info', 'warn', 'error']");
    });
  });

  it('filters hostile Prisma conflict targets before returning them', () => {
    expect(safeConflictFieldNames([
      'email', 'postgresql://user:SYNTHETIC_PRIVATE_TOKEN@db.invalid',
      { field: secret }, 'account_id',
    ])).toEqual(['email', 'account_id']);
    expect(safeConflictFieldNames(secret)).toEqual([]);
  });
});
