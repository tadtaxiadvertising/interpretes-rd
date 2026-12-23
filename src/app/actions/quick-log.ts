'use server';

import { createHash } from 'node:crypto';
import prisma from '@/lib/prisma';
import { validateAction } from '@/lib/auth/actions';
import type { ActionResult } from '@/lib/types';
import { revalidatePath } from 'next/cache';
import { revalidateInterpreterProfileRecords } from '@/lib/cache/revalidate-interpreter';
import { z } from 'zod';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';

const db = prisma;
const MAX_DURATION_MINUTES = 100_000;
const MAX_DB_AMOUNT = 99_999_999.99;

const QuickLogSchema = z.object({
  requestKey: z.string().uuid(),
  durationMinutes: z.coerce.number().int().min(0).max(MAX_DURATION_MINUTES),
  seconds: z.coerce.number().int().min(0).max(59),
});

type Receipt = { kind: 'CREATED'; id: number } | { kind: 'KEY_REUSED' } | { kind: 'SETTLED' } | { kind: 'LOCKED_PAYROLL' };

function payloadDigest(durationSeconds: number): string {
  return createHash('sha256').update(`quick-log:v1:${durationSeconds}`).digest('hex');
}

async function readCommittedReceipt(interpreterId: number, requestKey: string, digest: string): Promise<Receipt | null> {
  const saved = await db.quickLogRequest.findUnique({
    where: { interpreterId_requestKey: { interpreterId, requestKey } },
    select: { payloadHash: true, callSessionId: true },
  });
  if (!saved) return null;
  if (saved.payloadHash !== digest) return { kind: 'KEY_REUSED' };
  // The request row and its receipt are written in one transaction. A null
  // receipt is therefore treated as a conflict, never as permission to write.
  if (saved.callSessionId == null) return null;
  return { kind: 'CREATED', id: saved.callSessionId };
}

function isPrismaCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}

/**
 * Creates one Quick Log accounting operation. Replays with the same key and
 * payload return the original call receipt; reusing a key for another payload
 * is rejected. The request ledger, call and production writes commit atomically.
 */
export async function quickLog(formData: FormData): Promise<ActionResult<{ id: number }>> {
  const auth = await validateAction('interpreter');
  if ('error' in auth) return { success: false, error: auth.error, code: auth.code };

  const interpreterId = auth.profile.interpreterId;
  if (!interpreterId) {
    return { success: false, error: 'Interpreter profile not found', code: 'NOT_FOUND' };
  }

  let requestKey: string | null = null;
  let digest: string | null = null;

  try {
    const validated = QuickLogSchema.parse({
      requestKey: formData.get('requestKey'),
      durationMinutes: formData.get('durationMinutes'),
      seconds: formData.get('seconds'),
    });
    requestKey = validated.requestKey;
    const durationSeconds = validated.durationMinutes * 60 + validated.seconds;
    if (durationSeconds <= 0) {
      return { success: false, error: 'Duration must be positive', code: 'VALIDATION_ERROR' };
    }
    const requestDigest = payloadDigest(durationSeconds);
    digest = requestDigest;

    const interpreter = await db.interpreter.findUnique({
      where: { id: interpreterId },
      select: { id: true, tariffPerMinute: true },
    });
    if (!interpreter) {
      return { success: false, error: 'Interpreter not found', code: 'NOT_FOUND' };
    }

    const now = new Date();
    const startedAt = new Date(now.getTime() - durationSeconds * 1000);
    // Accounting belongs to the call's start day in Santo Domingo.
    const dayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santo_Domingo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(startedAt);
    const logDate = new Date(`${dayStr}T12:00:00Z`);
    const tariffSnapshot = Number(interpreter.tariffPerMinute);
    const callCost = Math.round((durationSeconds / 60) * tariffSnapshot * 100) / 100;

    if (
      interpreter.tariffPerMinute == null ||
      !Number.isFinite(tariffSnapshot) || tariffSnapshot < 0 ||
      !Number.isFinite(callCost) || callCost < 0 || callCost > MAX_DB_AMOUNT
    ) {
      return { success: false, error: 'Calculated call amount is outside the permitted range', code: 'VALIDATION_ERROR' };
    }

    const result = await db.$transaction(async (tx): Promise<Receipt> => {
      const previous = await tx.quickLogRequest.findUnique({
        where: { interpreterId_requestKey: { interpreterId, requestKey: validated.requestKey } },
        select: { payloadHash: true, callSessionId: true },
      });
      if (previous) {
        if (previous.payloadHash !== requestDigest) return { kind: 'KEY_REUSED' };
        return previous.callSessionId == null
          ? { kind: 'LOCKED_PAYROLL' }
          : { kind: 'CREATED', id: previous.callSessionId };
      }

      const existingLog = await tx.productionLog.findFirst({
        where: { interpreterId, date: logDate },
      });
      if (existingLog?.isSettled) return { kind: 'SETTLED' };

      const lockedPayroll = await tx.payrollRecord.findFirst({
        where: {
          OR: [
            { interpreterId, periodStart: { lte: logDate }, periodEnd: { gte: logDate } },
            ...(existingLog?.payrollRecordId ? [{ id: existingLog.payrollRecordId }] : []),
          ],
          AND: [{
            OR: [
              { paidAt: { not: null } },
              { status: { notIn: ['PENDING', 'Pendiente'] } },
              { status: null },
            ],
          }],
        },
        select: { id: true },
      });
      if (lockedPayroll) return { kind: 'LOCKED_PAYROLL' };

      // Unique(interpreterId, requestKey) serializes concurrent duplicate
      // submissions. The ledger is in this transaction, so no partial request
      // can be observed after commit.
      const request = await tx.quickLogRequest.create({
        data: {
          interpreterId,
          requestKey: validated.requestKey,
          payloadHash: requestDigest,
        },
        select: { id: true },
      });

      const session = await tx.callSession.create({
        data: {
          interpreterId,
          startedAt,
          endedAt: now,
          durationSeconds,
          tariffSnapshot,
          callCost,
          notes: 'Quick log by interpreter',
        },
        select: { id: true },
      });

      let productionLogId: number;
      const minutes = Math.floor(durationSeconds / 60);
      if (existingLog) {
        await tx.productionLog.update({
          where: { id: existingLog.id, isSettled: false },
          data: {
            interpretedMinutes: (existingLog.interpretedMinutes || 0) + minutes,
            callsAttended: (existingLog.callsAttended || 0) + 1,
          },
        });
        productionLogId = existingLog.id;
      } else {
        const createdLog = await tx.productionLog.create({
          data: {
            interpreterId,
            date: logDate,
            interpretedMinutes: minutes,
            callsAttended: 1,
            status: 'Completed',
            observaciones: 'Quick log sync',
            adherence: 100,
          },
          select: { id: true },
        });
        productionLogId = createdLog.id;
      }

      await tx.callProductionEntry.create({
        data: {
          callSessionId: session.id,
          interpreterId,
          productionDate: logDate,
          interpretedMinutes: minutes,
          callsAttended: 1,
          productionLogId,
        },
      });

      await tx.quickLogRequest.update({
        where: { id: request.id },
        data: { callSessionId: session.id },
      });

      return { kind: 'CREATED', id: session.id };
    }, { isolationLevel: 'Serializable' });

    if (result.kind === 'KEY_REUSED') {
      return { success: false, error: 'This request key was already used for a different duration. Start a new Quick Log operation.', code: 'CONFLICT' };
    }
    if (result.kind === 'LOCKED_PAYROLL') {
      return { success: false, error: 'This payroll period is approved, paid or otherwise locked and cannot be changed.', code: 'CONFLICT' };
    }
    if (result.kind === 'SETTLED') {
      return { success: false, error: 'This production log is already settled and cannot be changed.', code: 'CONFLICT' };
    }

    try {
      revalidatePath('/dashboard');
      revalidateInterpreterProfileRecords(interpreterId);
    } catch (error) {
      console.warn('Quick Log saved; cache revalidation failed:', safeServerErrorCategory(error));
    }
    return { success: true, data: { id: result.id } };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { success: false, error: 'Invalid input data', code: 'VALIDATION_ERROR' };
    }

    // A concurrent request may win the unique-key race or abort this
    // Serializable transaction. Read the durable receipt before returning an
    // error; never rerun the accounting writes blindly.
    if (requestKey && digest && (isPrismaCode(error, 'P2002') || isPrismaCode(error, 'P2034'))) {
      try {
        const receipt = await readCommittedReceipt(interpreterId, requestKey, digest);
        if (receipt?.kind === 'CREATED') {
          return { success: true, data: { id: receipt.id } };
        }
        if (receipt?.kind === 'KEY_REUSED') {
          return { success: false, error: 'This request key was already used for a different duration.', code: 'CONFLICT' };
        }
      } catch (readError) {
        console.error('quickLog receipt recovery failed:', safeServerErrorCategory(readError));
      }
    }

    if (isPrismaCode(error, 'P2025') || isPrismaCode(error, 'P2034') || isPrismaCode(error, 'P2002')) {
      return {
        success: false,
        error: 'The production period changed or the request could not be reconciled. Review call history before starting a new operation.',
        code: 'CONFLICT',
      };
    }
    console.error('quickLog failed:', safeServerErrorCategory(error));
    return { success: false, error: 'Failed to save quick log', code: 'INTERNAL_ERROR' };
  }
}
