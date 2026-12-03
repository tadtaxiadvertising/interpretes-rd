import type { RoleplayStatus } from '@prisma/client';
import { blockingAssignmentStatuses } from '@/lib/roleplay-assignment-ownership';

/**
 * Experimental policy only. NOT wired to any route.
 * Inputs must eventually come from immutable server-owned project versions
 * and the complete recipient-owned history read under a participant lock.
 * A browser fingerprint, package filename or local receipt is NOT identity.
 */
export type SequentialProjectPart = {number:number; digest:string};
export type SequentialProjectVersion = {id:string; parts:readonly SequentialProjectPart[]};
export type SequentialAssignmentHistory = {
  status:RoleplayStatus;
  projectVersionId:string|null;
  partNumber:number|null;
  partDigest:string|null;
  /** Canonical per-session QA verdict from trusted persisted evidence. Never
   * infer success solely from EVALUATED, a mutable candidate summary or UI. */
  qaVerdict?:'passed'|'failed'|'unknown';
};
export type SequentialPartDecision =
  | {allowed:true}
  | {allowed:false;reason:'invalid-project'|'unknown-part'|'inconsistent-history'|'duplicate-part'|'blocking-other-session'|'previous-part-missing'|'previous-part-not-reviewed'|'previous-part-failed'|'previous-part-verdict-unverified'|'future-part-exists'};

const MAX_PARTS=500;
const DIGEST=/^[a-f0-9]{64}$/;
const ID=/^[a-zA-Z0-9_-]{1,128}$/;

export function evaluateSequentialPart(
  version:SequentialProjectVersion,
  requestedPart:number,
  history:readonly SequentialAssignmentHistory[],
):SequentialPartDecision {
  const deny=(reason:Extract<SequentialPartDecision,{allowed:false}>['reason']):SequentialPartDecision=>({allowed:false,reason});
  // A frozen version contains contiguous, unique part identities; editorial
  // changes require a new version, never overwriting a published part.
  if(!ID.test(version.id)||version.parts.length<1||version.parts.length>MAX_PARTS||
      version.parts.some((part,index)=>part.number!==index+1||!DIGEST.test(part.digest))||
      new Set(version.parts.map(part=>part.digest)).size!==version.parts.length) return deny('invalid-project');
  if(!Number.isSafeInteger(requestedPart)||requestedPart<1||requestedPart>version.parts.length) return deny('unknown-part');
  const blocking=new Set<RoleplayStatus>(blockingAssignmentStatuses(true));
  const sameVersion=new Map<number,SequentialAssignmentHistory>();
  for(const row of history){
    if(row.projectVersionId!==version.id){
      // Never relax legacy or unrelated project protections.
      if(blocking.has(row.status)) return deny('blocking-other-session');
      continue;
    }
    if(row.partNumber===null||!Number.isSafeInteger(row.partNumber)||row.partNumber<1||
        row.partNumber>version.parts.length||row.partDigest!==version.parts[row.partNumber-1].digest||
        sameVersion.has(row.partNumber)) return deny('inconsistent-history');
    sameVersion.set(row.partNumber,row);
  }
  // Even cancelled/expired attempts must be reconciled, not silently replaced.
  if(sameVersion.has(requestedPart)) return deny('duplicate-part');
  if([...sameVersion.keys()].some(number=>number>requestedPart)) return deny('future-part-exists');
  for(let number=1;number<requestedPart;number++){
    const previous=sameVersion.get(number);
    if(!previous) return deny('previous-part-missing');
    if(previous.status==='FAILED' || previous.qaVerdict==='failed') return deny('previous-part-failed');
    if(previous.status!=='EVALUATED'&&previous.status!=='PASSED') return deny('previous-part-not-reviewed');
    // Both passing and failing QA writes use EVALUATED in current code.
    // Even legacy PASSED is not proof of a canonical verified part verdict.
    if(previous.qaVerdict!=='passed') return deny('previous-part-verdict-unverified');
  }
  return {allowed:true};
}
