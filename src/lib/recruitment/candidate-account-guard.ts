import type { Prisma } from '@prisma/client';
import { isProtectedAdminEmail, normalizeEmail } from '@/lib/admin-identity';

type CandidateAccountLookup = Pick<Prisma.TransactionClient, 'userProfile' | 'rbacUser' | 'interpreter'>;

/** A recruitment application is not authority to modify an operational account.
 * Check case-insensitive collisions; do not disclose account details.
 */
export async function inspectCandidateAccount(email: string, client: CandidateAccountLookup) {
  if (!email || email !== normalizeEmail(email) || isProtectedAdminEmail(email)) {
    return { allowed: false as const };
  }
  const [profiles, rbac, interpreter] = await Promise.all([
    client.userProfile.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, role: true, interpreterId: true, onboardingComplete: true },
      take: 2,
    }),
    client.rbacUser.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    }),
    client.interpreter.findFirst({
      where: { emailCorporativo: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    }),
  ]);
  const profile = profiles[0];
  if (rbac || interpreter || profiles.length > 1 ||
      (profile && (profile.email !== email || profile.role !== 'candidate' ||
        profile.interpreterId !== null || profile.onboardingComplete))) {
    return { allowed: false as const };
  }
  return { allowed: true as const, profile };
}

