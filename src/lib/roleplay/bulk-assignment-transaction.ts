import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  blockingAssignmentStatuses,
  bulkCandidateEligibilityScope,
  candidateAssignmentScope,
  interpreterAssignmentScope,
} from '@/lib/roleplay-assignment-ownership';
import { insertOpeningRequiredSession } from './bilingual-opening-assignment';

type Recipient = { id: number };
type Scenario = {
  title: string;
  durationLimitSec: number | null;
  scriptPrompt: string | null;
  studioTurn?: number | null;
  studioSpeaker?: string | null;
  studioLanguage?: string | null;
  sourceStartSec?: number | null;
  sourceEndSec?: number | null;
  expectedKeys?: string[];
};

export type BulkAssignmentResult = {
  created: Array<{ id: string; interpreterId: number | null }>;
  skippedCount: number;
};

export async function publishBulkRoleplayAssignments(
  db: Pick<PrismaClient, '$transaction'>,
  input: {
    recipients: readonly Recipient[];
    candidateBulk: boolean;
    scenarios: readonly Scenario[];
    audioUrls: readonly string[];
    firstBaseAudioPath: string;
    requiresOpening: boolean;
    libraryFingerprint?: string | null;
  },
): Promise<BulkAssignmentResult> {
  const recipients = [...input.recipients].sort((left, right) => left.id - right.id);
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    if (input.candidateBulk) {
      for (const recipient of recipients) {
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`roleplay:candidate:${recipient.id}`}, 0))) AS acquired_lock`;
      }
    }
    if (input.libraryFingerprint) {
      const fingerprint = input.libraryFingerprint;
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`roleplay:library:${fingerprint}`}, 0))) AS acquired_lock`;
      const visibility = await tx.roleplayLibraryArchive.findUnique({ where: { fingerprint }, select: { archivedAt: true } });
      if (visibility?.archivedAt) throw new Error('Roleplay library snapshot archived during assignment');
    }

    const created: BulkAssignmentResult['created'] = [];
    let skippedCount = 0;
    for (const recipient of recipients) {
      if (!input.candidateBulk) {
        await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${`roleplay:interpreter:${recipient.id}`}, 0))) AS acquired_lock`;
      }
      const stillActive = input.candidateBulk
        ? await tx.recruitmentCandidate.findFirst({ where: { id: recipient.id, ...bulkCandidateEligibilityScope() }, select: { id: true } })
        : await tx.interpreter.findFirst({ where: { id: recipient.id, status: 'Activo' }, select: { id: true } });
      const existing = stillActive ? await tx.roleplaySession.findFirst({
        where: {
          ...(input.candidateBulk ? candidateAssignmentScope(recipient.id) : interpreterAssignmentScope(recipient.id)),
          status: { in: blockingAssignmentStatuses(true) },
        },
        select: { id: true },
      }) : { id: 'inactive' };
      if (!stillActive || existing) {
        skippedCount++;
        continue;
      }

      const scenarioRows = input.scenarios.map((scenario, index) => ({
        order: index,
        title: scenario.title,
        baseAudioUrl: input.audioUrls[index],
        durationLimitSec: scenario.durationLimitSec,
        scriptPrompt: scenario.scriptPrompt,
        studioTurn: scenario.studioTurn,
        studioSpeaker: scenario.studioSpeaker,
        studioLanguage: scenario.studioLanguage,
        sourceStartSec: scenario.sourceStartSec,
        sourceEndSec: scenario.sourceEndSec,
        expectedKeys: scenario.expectedKeys ?? [],
      }));
      const sessionData = {
        interpreterId: input.candidateBulk ? null : recipient.id,
        recruitmentCandidateId: input.candidateBulk ? recipient.id : null,
        baseAudioUrl: input.audioUrls[0],
        baseAudioPath: input.firstBaseAudioPath,
        status: input.candidateBulk ? 'DRAFT' as const : 'INVITED' as const,
      };
      const session = input.requiresOpening
        ? await insertOpeningRequiredSession(tx, sessionData)
        : await tx.roleplaySession.create({ data: { ...sessionData, scenarios: { create: scenarioRows } }, select: { id: true } });
      if (input.requiresOpening) {
        await tx.roleplaySession.update({ where: { id: session.id }, data: { scenarios: { create: scenarioRows } } });
      }
      if (input.candidateBulk) {
        await tx.roleplayAccess.create({
          data: {
            sessionId: session.id,
            tokenHash: createHash('sha256').update(randomBytes(32).toString('hex')).digest('hex'),
            inviteCode: randomBytes(12).toString('hex').toUpperCase(),
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        });
      }
      created.push({ id: session.id, interpreterId: input.candidateBulk ? null : recipient.id });
    }
    return { created, skippedCount };
  }, input.candidateBulk ? { timeout: 60_000 } : undefined);
}
