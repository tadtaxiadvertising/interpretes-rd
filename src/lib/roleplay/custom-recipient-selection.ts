/** A bounded, explicit selection. Missing or malformed input never means "all". */
export const MAX_CUSTOM_ROLEPLAY_RECIPIENTS = 50;
// Prisma Int maps to PostgreSQL integer, not JavaScript's safe integer range.
export const MAX_CUSTOM_ROLEPLAY_RECIPIENT_ID = 2147483647;
export type CustomRoleplayRecipientType = 'selected-candidates' | 'selected-interpreters';

export function isCustomRoleplayRecipientType(value: unknown): value is CustomRoleplayRecipientType {
  return value === 'selected-candidates' || value === 'selected-interpreters';
}

/** Shared by preview and a future publication contract. Reject duplicates rather
 * than silently changing the requested group. IDs are sorted for lock ordering. */
export function parseCustomRoleplayRecipientIds(raw: readonly unknown[]): number[] | null {
  if (raw.length < 1 || raw.length > MAX_CUSTOM_ROLEPLAY_RECIPIENTS) return null;
  const ids = new Set<number>();
  for (const item of raw) {
    if (typeof item !== 'string' || !/^[1-9][0-9]{0,15}$/.test(item)) return null;
    const id = Number(item);
    if (!Number.isSafeInteger(id) || id > MAX_CUSTOM_ROLEPLAY_RECIPIENT_ID || ids.has(id)) return null;
    ids.add(id);
  }
  return [...ids].sort((a,b)=>a-b);
}

/** Report only the requested IDs. Inactive and unknown IDs have the same status. */
export function summarizeCustomRoleplayRecipients(
  requested: readonly number[], active: readonly number[], blocked: readonly (number | null)[],
) {
  const activeIds = new Set(active);
  const blockedIds = new Set(blocked);
  const recipients = requested.map(id => ({
    id,
    status: !activeIds.has(id) ? 'unavailable' as const
      : blockedIds.has(id) ? 'blocked' as const : 'eligible' as const,
  }));
  const eligibleCount = recipients.filter(item=>item.status==='eligible').length;
  const skippedCount = recipients.filter(item=>item.status==='blocked').length;
  const unavailableCount = requested.length - eligibleCount - skippedCount;
  return {requestedCount:requested.length,activeCount:eligibleCount+skippedCount,eligibleCount,skippedCount,unavailableCount,recipients};
}
