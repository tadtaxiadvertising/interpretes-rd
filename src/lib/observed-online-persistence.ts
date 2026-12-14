import { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';

/**
 * Internal server-only adapter for the staged presence schema.
 * No default activation. Never enable before schema/ACL preflight, retention,
 * capacity and rollout review. This is observed presence, not payable time.
 */
function enabled() {
  return process.env.OBSERVED_ONLINE_TIME_ENABLED === 'true';
}

async function boundedQuery<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL statement_timeout = '750ms'`;
    return work(tx);
  }, { isolationLevel: 'ReadCommitted', maxWait: 500, timeout: 1500 });
}

/** Only call after a successful authenticated interpreter heartbeat.
 * No user-provided interpreter ID or timestamp, and no automatic retry.
 * A telemetry failure must not turn a successful heartbeat into a failure.
 */
export async function recordObservedOnlineHeartbeat(interpreterId: number, receivedAt: Date): Promise<void> {
  if (!enabled()) return;
  if (!Number.isSafeInteger(interpreterId) || interpreterId <= 0 ||
    interpreterId > 2147483647 || !Number.isFinite(receivedAt.getTime())) return;
  try {
    await boundedQuery(tx => tx.$queryRaw`
      SELECT public.record_interpreter_online_observation(${interpreterId}::integer, ${receivedAt}::timestamptz)
    `);
  } catch (error) {
    console.warn('[OBSERVED_ONLINE] Capture unavailable:', safeServerErrorCategory(error));
  }
}

export type OnlineMonthRead =
  | { status: 'disabled' | 'unavailable' }
  | { status: 'ready'; byId: Map<number, number> };

/** Caller must authorize admin directory access before invoking this reader. */
export async function readObservedOnlineMonth(interpreterIds: number[], period: string): Promise<OnlineMonthRead> {
  if (!enabled()) return { status: 'disabled' };
  if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) return { status: 'unavailable' };
  if (interpreterIds.length === 0 || period < '2001-01') return { status: 'ready', byId: new Map() };
  try {
    const rows = await boundedQuery(tx => tx.$queryRaw<{ interpreter_id: number; observed_ms: bigint }[]>`
      SELECT interpreter_id, observed_ms FROM public.interpreter_online_month
      WHERE period_start = ${period + '-01'}::date AND interpreter_id IN (${Prisma.join(interpreterIds)})
    `);
    const byId = new Map<number, number>();
    for (const row of rows) {
      if (typeof row.observed_ms !== 'bigint' || row.observed_ms < BigInt(0) || row.observed_ms > BigInt(2678400000)) {
        throw new Error('Invalid monthly observation aggregate');
      }
      byId.set(row.interpreter_id, Number(row.observed_ms));
    }
    return { status: 'ready', byId };
  } catch (error) {
    console.warn('[OBSERVED_ONLINE] Read unavailable:', safeServerErrorCategory(error));
    return { status: 'unavailable' };
  }
}
