import { verifyRoleplayQaRevisionEvidence } from './qa-revision-evidence';
import { previewRoleplayQaCorrection } from './qa-correction-preview';
import { roleplayDimensionCents } from './decimal-scoring';
import { ROLEPLAY_DIMENSIONS } from './scoring';

type Original = Parameters<typeof verifyRoleplayQaRevisionEvidence>[0];
type Revision = Parameters<typeof verifyRoleplayQaRevisionEvidence>[1][number];
type Proposal = Parameters<typeof previewRoleplayQaCorrection>[1] & {requestId:string};
type Context = Omit<Parameters<typeof previewRoleplayQaCorrection>[2], 'currentRevision'>;
type Actors = {requestedBy:string; approvedBy:string};

export const MAX_QA_REVISIONS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Experimental request preparation only, never an authorization or persistence API.
 * No approver identity is required or fabricated before an actual review.
 * Inputs must come from complete scoped evidence and an authenticated requester.
 * Global request UUID uniqueness must be checked by a future write service.
 */
export function prepareRoleplayQaCorrectionRequest(
  original: Original, revisions: readonly Revision[], proposal: Proposal,
  context: Context, requestedBy: string,
) {
  const reject = (reason: string) => ({prepared:false as const,reason});
  if (revisions.length >= MAX_QA_REVISIONS) return reject('revision-limit');
  const evidence = verifyRoleplayQaRevisionEvidence(original,revisions);
  if (!evidence.verified) return reject(evidence.reason);
  if (proposal.expectedSessionId !== original.sessionId || proposal.expectedQaScoreId !== original.qaScoreId)
    return reject('invalid-identity');
  const requestId = proposal.requestId.toLowerCase();
  if (!UUID.test(requestId)) return reject('invalid-request-id');
  // Do not turn a repeated UUID into an implicit success: a future service
  // must compare full payload, scope and actor authorization for replay.
  if (revisions.some(row => row.requestId.toLowerCase() === requestId)) return reject('duplicate-request');
  if (typeof requestedBy !== 'string' || !requestedBy.trim() ||
      requestedBy !== requestedBy.trim() || requestedBy.length > 256) return reject('invalid-actors');

  const current = revisions.length ? revisions[revisions.length - 1].after : original.score;
  const [protocol,interpretation,language,service,technical] = current.dimensions.map(value=>value/100);
  const preview = previewRoleplayQaCorrection({
    sessionId:original.sessionId,qaScoreId:original.qaScoreId,status:original.status,
    productionLogId:original.productionLogId,
    dimensions:{protocol,interpretation,language,service,technical},
    totalScore:current.total/100,criticalError:current.criticalError,
  },proposal,{...context,currentRevision:evidence.revision});
  if (!preview.allowed) return reject(preview.reason);

  const draft = {
    sessionId:original.sessionId,originalQaId:original.qaScoreId,expectedRevision:evidence.revision,
    requestId,requestedBy,reason:preview.reason,formulaVersion:preview.formulaVersion,
    before:{...current,dimensions:[...current.dimensions]},
    after:{
      dimensions:ROLEPLAY_DIMENSIONS.map(key=>roleplayDimensionCents(proposal.dimensions[key])),
      criticalError:proposal.criticalError,total:Math.round(preview.after.totalScore*100),
    },
  };
  return {prepared:true as const,draft,requiresReconciliation:true as const,activationAuthorized:false as const};
}

/** Existing two-actor preview. A draft does not attest that approval occurred. */
export function prepareRoleplayQaRevision(
  original: Original, revisions: readonly Revision[], proposal: Proposal,
  context: Context, actors: Actors,
) {
  const requestedBy = actors.requestedBy.trim();
  const approvedBy = actors.approvedBy.trim();
  const request = prepareRoleplayQaCorrectionRequest(original,revisions,proposal,context,requestedBy);
  if (!request.prepared) return request;
  const reject = (reason: string) => ({prepared:false as const,reason});
  if (!approvedBy || approvedBy.length > 256 || requestedBy === approvedBy) return reject('invalid-actors');
  const {expectedRevision,...content}=request.draft;
  const draft:Revision={...content,revision:expectedRevision+1,approvedBy};
  // Check the exact row representation against the same reader contract.
  const next = verifyRoleplayQaRevisionEvidence({...original,frozen:true},[...revisions,draft]);
  if (!next.verified) return reject(next.reason);
  return {prepared:true as const,draft,requiresReconciliation:true as const,activationAuthorized:false as const};
}
