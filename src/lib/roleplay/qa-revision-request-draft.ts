import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { parseQaCorrectionRequestInput } from './qa-revision-request-input';
import { authorizeQaRevisionActor } from './qa-revision-actor-authorization';
import { inspectQaCorrectionCandidateScope } from './qa-revision-candidate-scope';
import { inspectQaRevisionEligibility } from './qa-revision-eligibility';
import { readAndPrepareRoleplayQaCorrectionRequest } from './qa-revision-read';

type Db = Pick<PrismaClient,'$transaction'>;

/**
 * Experimental authenticated preparation, NOT a route or persistence service.
 * Requires an explicit candidate grant for the authenticated current duty.
 * No approver or requester identity is accepted from the proposal.
 * Repeatable read proves a consistent snapshot, not current write eligibility.
 */
export async function prepareAuthenticatedQaCorrectionRequest(
  db:Db,sessionId:string,candidateId:number,input:unknown,
) {
  const parsed=parseQaCorrectionRequestInput(input);
  if (!parsed.valid) return {prepared:false as const,reason:parsed.reason};
  const proposal=parsed.proposal;
  if (typeof sessionId!=='string' || !sessionId.trim() || proposal.expectedSessionId!==sessionId ||
      !Number.isSafeInteger(candidateId) || candidateId<1 || candidateId>2147483647) {
    return {prepared:false as const,reason:'invalid-identity'};
  }
  return db.$transaction(async tx=>{
    const actor=await authorizeQaRevisionActor(tx,'request');
    if (!actor.authorized) return {prepared:false as const,reason:'permission-unavailable'};
    const scope=await inspectQaCorrectionCandidateScope(tx,actor.actorId,'request',sessionId,candidateId);
    if (!scope.authorized) return {prepared:false as const,reason:scope.reason};
    const eligibility=await inspectQaRevisionEligibility(tx,sessionId,candidateId);
    if (!eligibility.eligible) return {prepared:false as const,reason:'unverified-context'};
    const result=await readAndPrepareRoleplayQaCorrectionRequest(
      tx,sessionId,candidateId,proposal,eligibility.context,actor.actorId,
    );
    if (!result.prepared) return result;
    return {...result,draft:{...result.draft,candidateId}};
  },{isolationLevel:'RepeatableRead'});
}
