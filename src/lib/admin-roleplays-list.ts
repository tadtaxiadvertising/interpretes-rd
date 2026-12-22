import type { Prisma, RoleplayStatus } from '@prisma/client';

export const ADMIN_ROLEPLAY_PAGE_SIZE = 20;
export const ADMIN_ROLEPLAY_FILTERABLE_STATUSES = [
  'DRAFT', 'INVITED', 'STARTED', 'IN_PROGRESS', 'SUBMITTED',
  'UNDER_REVIEW', 'EVALUATED', 'PASSED', 'FAILED', 'EXPIRED', 'CANCELLED',
] as const satisfies readonly RoleplayStatus[];

export type AdminRoleplaySearchParams = {
  search?: string;
  status?: string;
  participantType?: string;
  page?: string;
};

export function parseAdminRoleplayFilters(params: AdminRoleplaySearchParams) {
  const search = (params.search ?? '').trim().slice(0, 100);
  const status: RoleplayStatus | 'all' =
    ADMIN_ROLEPLAY_FILTERABLE_STATUSES.find(value => value === params.status) ?? 'all';
  const participantType = params.participantType === 'candidate' || params.participantType === 'interpreter'
    ? params.participantType : 'all';
  const parsedPage = Number(params.page);
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0
    ? Math.min(parsedPage, 100000) : 1;
  return { search, status, participantType, page };
}

export type AdminRoleplayFilters = ReturnType<typeof parseAdminRoleplayFilters>;

/**
 * A historical recruitment session can contain both identifiers.
 * Recruitment ownership takes precedence; never count those sessions as
 * interpreter practice just because an old interpreterId was retained.
 */
export function buildAdminRoleplayWhere(filters: AdminRoleplayFilters): Prisma.RoleplaySessionWhereInput {
  const where: Prisma.RoleplaySessionWhereInput = {};
  if (filters.status !== 'all') where.status = filters.status;
  if (filters.participantType === 'interpreter') {
    where.interpreterId = { not: null };
    where.recruitmentCandidateId = null;
  }
  if (filters.participantType === 'candidate') where.recruitmentCandidateId = { not: null };
  if (filters.search) {
    const textFilter = { contains: filters.search, mode: 'insensitive' as const };
    where.OR = [];
    if (filters.participantType !== 'candidate') {
      where.OR.push({
        interpreterId: { not: null },
        recruitmentCandidateId: null,
        OR: [
          { interpreter: { name: textFilter } },
          { interpreter: { emailCorporativo: textFilter } },
          { interpreter: { externalId: textFilter } },
        ],
      });
    }
    if (filters.participantType !== 'interpreter') {
      where.OR.push({
        recruitmentCandidateId: { not: null },
        OR: [
          { recruitmentCandidate: { name: textFilter } },
          { recruitmentCandidate: { email: textFilter } },
        ],
      });
    }
  }
  return where;
}

type AdminRoleplayParticipantSource = {
  recruitmentCandidateId: number | null;
  interpreterId: number | null;
  recruitmentCandidate: { name: string | null; email: string | null } | null;
  interpreter: { name: string | null; emailCorporativo: string | null; externalId: string | null } | null;
};

/** Use the canonical foreign keys, never the presence of a legacy relation. */
export function getAdminRoleplayParticipant(session: AdminRoleplayParticipantSource) {
  if (session.recruitmentCandidateId !== null) {
    return {
      type: 'candidate', label: 'Candidato',
      name: session.recruitmentCandidate?.name ?? null,
      email: session.recruitmentCandidate?.email ?? null,
      externalId: null,
    } as const;
  }
  if (session.interpreterId !== null) {
    return {
      type: 'interpreter', label: 'Intérprete',
      name: session.interpreter?.name ?? null,
      email: session.interpreter?.emailCorporativo ?? null,
      externalId: session.interpreter?.externalId ?? null,
    } as const;
  }
  return { type: 'unassigned', label: 'Sin participante', name: null, email: null, externalId: null } as const;
}

/** Keep SQL OFFSET and the visible page number in sync, even with stale URLs. */
export function boundAdminRoleplayPage(requestedPage: number, total: number): number {
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / ADMIN_ROLEPLAY_PAGE_SIZE));
  return Number.isSafeInteger(requestedPage) && requestedPage >= 1
    ? Math.min(requestedPage, pages) : 1;
}
