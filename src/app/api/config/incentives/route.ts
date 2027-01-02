import prisma from '@/lib/prisma';
import { IncentiveConfigSchema } from '@/lib/api-schemas';
import { apiError, parseJsonBody } from '@/lib/api-responses';
import { guardApiAuth } from '@/lib/api-auth';
import { privateAdminJson, privateAdminResponse } from '@/lib/security/private-admin-response';
import { safeServerErrorCategory } from '@/lib/security/safe-server-error';
import { InvalidIncentiveConfigError, parseStoredIncentiveTiers } from '@/lib/payroll/incentive-config';

const db = prisma;

/**
 * GET /api/config/incentives
 * Lee todos los tiers de incentivos desde SystemConfig.
 * Retorna los pares key/value agrupados por tier.
 */
export async function GET(request: Request) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateAdminResponse(denied);

    const configs = await db.systemConfig.findMany({
      where: {
        key: {
          startsWith: 'tier',
        },
      },
      orderBy: { key: 'asc' },
    });

    // Agrupar en tiers legibles
    const tiers: Record<string, { hours?: string; bonus?: string; hoursDescription?: string; bonusDescription?: string }> = {};

    for (const config of configs) {
      const match = config.key.match(/^tier(\d+)_(hours|bonus)$/);
      if (!match) continue;

      const tierKey = `tier${match[1]}`;
      if (!tiers[tierKey]) tiers[tierKey] = {};

      if (match[2] === 'hours') {
        tiers[tierKey].hours = config.value;
        tiers[tierKey].hoursDescription = config.description ?? undefined;
      } else {
        tiers[tierKey].bonus = config.value;
        tiers[tierKey].bonusDescription = config.description ?? undefined;
      }
    }

    return privateAdminJson({
      success: true,
      tiers,
      raw: configs,
    });
  } catch (error) {
    console.error('[GET /api/config/incentives] Error:', safeServerErrorCategory(error));
    return privateAdminResponse(apiError({ error, fallback: 'Failed to fetch incentive config', exposeMessage: false }));
  }
}

/**
 * POST /api/config/incentives
 * Crea o actualiza los tiers de incentivos en SystemConfig.
 * 
 * Body:
 * {
 *   tiers: [
 *     { tierNumber: 1, hours: 100, bonus: 50.00 },
 *     { tierNumber: 2, hours: 150, bonus: 100.00 },
 *     { tierNumber: 3, hours: 200, bonus: 200.00 }
 *   ]
 * }
 */
export async function POST(request: Request) {
  try {
    const denied = await guardApiAuth(request, 'admin');
    if (denied) return privateAdminResponse(denied);

    const { tiers } = await parseJsonBody(request, IncentiveConfigSchema);

    // A repeated tier is ambiguous, even if both entries happen to agree.
    // Reject it before creating any transactional writes.
    if (new Set(tiers.map(tier => tier.tierNumber)).size !== tiers.length) {
      return privateAdminJson({ success: false, error: 'Duplicate incentive tier' }, { status: 400 });
    }

    // Save every hours/bonus pair in one transaction. Use a stable lock
    // order for concurrent requests, but preserve the caller's result order.
    const orderedTiers = [...tiers].sort((a, b) => a.tierNumber - b.tierNumber);
    const results = await db.$transaction(async (tx) => {
      // Serialize every dedicated incentive writer, including disjoint tiers.
      // A row lock on only the submitted keys cannot protect global thresholds.
      // Transaction-scoped lock; the database releases it on commit/rollback.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(731912, 1846)`;
      const saved = new Map<number, {
        hoursRecord: Awaited<ReturnType<typeof tx.systemConfig.upsert>>;
        bonusRecord: Awaited<ReturnType<typeof tx.systemConfig.upsert>>;
      }>();
      for (const tier of orderedTiers) {
        const hoursKey = `tier${tier.tierNumber}_hours`;
        const bonusKey = `tier${tier.tierNumber}_bonus`;
  
        // Upsert hours
        const hoursRecord = await tx.systemConfig.upsert({
          where: { key: hoursKey },
          update: {
            value: String(tier.hours),
            description: `Minimum hours for tier ${tier.tierNumber} incentive`,
          },
          create: {
            key: hoursKey,
            value: String(tier.hours),
            description: `Minimum hours for tier ${tier.tierNumber} incentive`,
          },
        });
  
        // Upsert bonus
        const bonusRecord = await tx.systemConfig.upsert({
          where: { key: bonusKey },
          update: {
            value: String(tier.bonus),
            description: `Bonus amount (RD$) for tier ${tier.tierNumber}`,
          },
          create: {
            key: bonusKey,
            value: String(tier.bonus),
            description: `Bonus amount (RD$) for tier ${tier.tierNumber}`,
          },
        });
  
        saved.set(tier.tierNumber, { hoursRecord, bonusRecord });
      }
      // Validate the entire resulting configuration, not just submitted tiers.
      // A rejection here rolls back all writes in this transaction.
      const finalConfigs = await tx.systemConfig.findMany({
        where: { key: { startsWith: 'tier' } },
        select: { key: true, value: true },
      });
      parseStoredIncentiveTiers(finalConfigs);
      return tiers.map(tier => saved.get(tier.tierNumber)!);
    });

    return privateAdminJson({
      success: true,
      message: `${tiers.length} tier(s) saved successfully`,
      results,
    });
  } catch (error) {
    if (error instanceof InvalidIncentiveConfigError) {
      return privateAdminJson({ success: false, error: 'Invalid incentive configuration' }, { status: 409 });
    }
    console.error('[POST /api/config/incentives] Error:', safeServerErrorCategory(error));
    return privateAdminResponse(apiError({ error, fallback: 'Failed to save incentive config', exposeMessage: false }));
  }
}
