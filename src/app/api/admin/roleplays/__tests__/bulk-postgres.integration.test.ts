// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';
import { readRoleplayCreationCiTarget } from '../../../../../../scripts/roleplay-creation-ci-target.mjs';

vi.unmock('@/lib/prisma');
import prisma from '@/lib/prisma';
import { publishBulkRoleplayAssignments } from '@/lib/roleplay/bulk-assignment-transaction';

const allowedTarget = (() => {
  try { readRoleplayCreationCiTarget(process.env); return true; }
  catch { return false; }
})();
const scenario = [{ title: 'Synthetic fixture', durationLimitSec: 30, scriptPrompt: 'Synthetic test only' }];
const audioUrls = ['https://synthetic.invalid/roleplay-audio/fixture.webm'];

async function createCandidate(tag: string) {
  const candidate = await prisma.recruitmentCandidate.create({ data: { name: `Synthetic ${tag}`, email: `${tag}@example.invalid` } });
  await prisma.recruitmentApplication.create({ data: { candidateId: candidate.id, status: 'APPLIED' } });
  return candidate.id;
}

function publish(ids: number[], candidateBulk = true) {
  return publishBulkRoleplayAssignments(prisma, {
    recipients: ids.map(id => ({ id })), candidateBulk, scenarios: scenario, audioUrls,
    firstBaseAudioPath: audioUrls[0], requiresOpening: false,
  });
}

describe('bulk roleplay publication against isolated PostgreSQL', () => {
  it.skipIf(!allowedTarget)('serializes overlapping admins, rechecks eligibility, rolls back, retries and keeps recipient types isolated', async () => {
    const candidateIds: number[] = [];
    const interpreterIds: number[] = [];
    const tag = `bulk-${crypto.randomUUID()}`;
    try {
      for (let round = 0; round < 5; round++) {
        const cohort = await Promise.all([0, 1, 2].map(index => createCandidate(`${tag}-${round}-${index}`)));
        candidateIds.push(...cohort);
        const [a, b, c] = cohort;
        const outcomes = await Promise.all([publish([a, b]), publish([a, c]), publish([b, c])]);
        expect(outcomes.reduce((sum, outcome) => sum + outcome.created.length, 0)).toBe(3);
        expect(outcomes.reduce((sum, outcome) => sum + outcome.skippedCount, 0)).toBe(3);
        const sessions = await prisma.roleplaySession.findMany({ where: { recruitmentCandidateId: { in: cohort } }, include: { access: true, scenarios: true } });
        expect(sessions).toHaveLength(3);
        expect(new Set(sessions.map(session => session.recruitmentCandidateId)).size).toBe(3);
        expect(sessions.every(session => session.interpreterId === null && session.access && session.scenarios.length === 1)).toBe(true);
        expect(await prisma.roleplayAccess.count({ where: { sessionId: { in: sessions.map(session => session.id) } } })).toBe(3);
        const replay = await publish([a, b]);
        expect(replay.created).toHaveLength(0);
        expect(replay.skippedCount).toBe(2);
        expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: { in: cohort } } })).toBe(3);
      }

      const duplicateSelectionId = await createCandidate(`${tag}-duplicate-selection`);
      candidateIds.push(duplicateSelectionId);
      const duplicateSelection = await publish([duplicateSelectionId, duplicateSelectionId]);
      expect(duplicateSelection.created).toHaveLength(1);
      expect(duplicateSelection.skippedCount).toBe(1);
      expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: duplicateSelectionId } })).toBe(1);

      const historyId = await createCandidate(`${tag}-history`);
      candidateIds.push(historyId);
      const originalAssignment = await publish([historyId]);
      expect(originalAssignment.created).toHaveLength(1);
      await prisma.roleplaySession.update({ where: { id: originalAssignment.created[0]!.id }, data: { status: 'SUBMITTED' } });
      const replacementAssignment = await publish([historyId]);
      expect(replacementAssignment.created).toHaveLength(0);
      expect(replacementAssignment.skippedCount).toBe(1);
      const history = await prisma.roleplaySession.findMany({
        where: { recruitmentCandidateId: historyId }, select: { status: true },
      });
      expect(history).toEqual([{ status: 'SUBMITTED' }]);

      const eligibilityId = await createCandidate(`${tag}-eligibility`);
      candidateIds.push(eligibilityId);
      await prisma.recruitmentApplication.update({ where: { candidateId: eligibilityId }, data: { status: 'REJECTED' } });
      const rejected = await publish([eligibilityId]);
      expect(rejected.created).toHaveLength(0);
      await prisma.recruitmentApplication.update({ where: { candidateId: eligibilityId }, data: { status: 'APPLIED' } });
      const changedEligibility = await publish([eligibilityId]);
      expect(changedEligibility.created).toHaveLength(1);
      expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: eligibilityId } })).toBe(1);

      const rollbackId = await createCandidate(`${tag}-rollback`);
      candidateIds.push(rollbackId);
      const sqlTag = tag.replaceAll('-', '_');
      await prisma.$executeRawUnsafe(`CREATE FUNCTION public.${sqlTag}_fail_access() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER ${sqlTag}_fail_access BEFORE INSERT ON public.roleplay_access FOR EACH ROW EXECUTE FUNCTION public.${sqlTag}_fail_access()`);
      await expect(publish([rollbackId])).rejects.toThrow();
      expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: rollbackId } })).toBe(0);
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${sqlTag}_fail_access ON public.roleplay_access`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION public.${sqlTag}_fail_access()`);
      const retry = await publish([rollbackId]);
      expect(retry.created).toHaveLength(1);
      expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: rollbackId } })).toBe(1);

      const collisionId = await createCandidate(`${tag}-collision`);
      candidateIds.push(collisionId);
      const interpreter = await prisma.interpreter.create({ data: { id: collisionId, externalId: `${tag}-interpreter`, name: 'Synthetic interpreter', tariffPerMinute: '0.01', status: 'Activo' } });
      interpreterIds.push(interpreter.id);
      expect(collisionId).toBe(interpreter.id);
      const interpreterResult = await publish([interpreter.id], false);
      expect(interpreterResult.created).toHaveLength(1);
      expect(await prisma.roleplaySession.count({ where: { recruitmentCandidateId: collisionId } })).toBe(0);
      const interpreterSessions = await prisma.roleplaySession.findMany({ where: { interpreterId: interpreter.id } });
      expect(interpreterSessions).toHaveLength(1);
      expect(interpreterSessions[0].recruitmentCandidateId).toBeNull();
    } finally {
      if (candidateIds.length) {
        await prisma.roleplaySession.deleteMany({ where: { recruitmentCandidateId: { in: candidateIds } } });
        await prisma.recruitmentCandidate.deleteMany({ where: { id: { in: candidateIds } } });
      }
      if (interpreterIds.length) {
        await prisma.roleplaySession.deleteMany({ where: { interpreterId: { in: interpreterIds } } });
        await prisma.interpreter.deleteMany({ where: { id: { in: interpreterIds } } });
      }
    }
  }, 120_000);
});

afterAll(async () => { if (allowedTarget) await prisma.$disconnect(); });
