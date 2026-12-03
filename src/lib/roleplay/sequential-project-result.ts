import { evaluateSequentialPart, type SequentialAssignmentHistory, type SequentialProjectVersion } from './sequential-project-policy';
import { verifySequentialQaEvidence, type SequentialQaEvidence } from './sequential-qa-evidence';

/** Experimental read-only summary of one recipient's complete, locked history.
 * The caller must establish ownership and immutable project identity server-side.
 * Neither this summary nor its proposed equal-part average authorizes a
 * recruitment transition, publication or update to resultRoleplay. */
export type SequentialProjectResultRow = Omit<SequentialAssignmentHistory,'qaVerdict'> & {
  sessionId:string;
  qa:SequentialQaEvidence|null;
};
export type SequentialProjectPartResult = {
  number:number;
  state:'missing'|'pending'|'unverified'|'failed'|'passed';
  totalScore:number|null;
};
export type SequentialProjectResult =
  | {state:'invalid';reason:'invalid-project'|'inconsistent-history'|'blocking-other-session'}
  | {state:'incomplete'|'review-required'|'complete';parts:SequentialProjectPartResult[];passedCount:number;nextPart:number|null;proposedAverage:number|null};

export function summarizeSequentialProject(
  version:SequentialProjectVersion,
  history:readonly SequentialProjectResultRow[],
):SequentialProjectResult {
  if(!evaluateSequentialPart(version,1,[]).allowed) return {state:'invalid',reason:'invalid-project'};
  const invalid=():SequentialProjectResult=>({state:'invalid',reason:'inconsistent-history'});
  const byPart=new Map<number,SequentialProjectResultRow>();
  const sessions=new Set<string>();
  const scores=new Set<number>();
  const verifiedHistory:SequentialAssignmentHistory[]=[];
  for(const row of history){
    if(!row.sessionId.trim()||sessions.has(row.sessionId)) return invalid();
    sessions.add(row.sessionId);
    if(row.projectVersionId!==version.id){
      verifiedHistory.push(row);
      continue;
    }
    if(row.partNumber===null||!Number.isSafeInteger(row.partNumber)||row.partNumber<1||
        row.partNumber>version.parts.length||row.partDigest!==version.parts[row.partNumber-1].digest||
        byPart.has(row.partNumber)) return invalid();
    if(row.qa){
      if(row.qa.sessionId!==row.sessionId||row.qa.status!==row.status) return invalid();
      if(row.qa.qaScoreId!==null){
        if(scores.has(row.qa.qaScoreId)) return invalid();
        scores.add(row.qa.qaScoreId);
      }
    }
    byPart.set(row.partNumber,row);
    verifiedHistory.push({...row,qaVerdict:row.qa?verifySequentialQaEvidence(row.qa).verdict:'unknown'});
  }
  const unrelated=evaluateSequentialPart(version,1,verifiedHistory.filter(row=>row.projectVersionId!==version.id));
  if(!unrelated.allowed) return {state:'invalid',reason:'blocking-other-session'};
  const parts:SequentialProjectPartResult[]=version.parts.map(({number})=>{
    const row=byPart.get(number);
    if(!row) return {number,state:'missing',totalScore:null};
    const qa=row.qa?verifySequentialQaEvidence(row.qa):null;
    if(row.status==='FAILED'||qa?.verdict==='failed') return {number,state:'failed',totalScore:qa?.verdict==='failed'?qa.totalScore:null};
    if(!['EVALUATED','PASSED'].includes(row.status)) return {number,state:'pending',totalScore:null};
    if(!qa||qa.verdict!=='passed') return {number,state:'unverified',totalScore:null};
    return {number,state:'passed',totalScore:qa.totalScore};
  });
  const passedCount=parts.filter(part=>part.state==='passed').length;
  // Reject history containing a later assignment after a missing or
  // unresolved predecessor, rather than presenting a misleading summary.
  const firstUnpassed=parts.findIndex(part=>part.state!=='passed');
  if(firstUnpassed!==-1&&parts.slice(firstUnpassed+1).some(part=>part.state!=='missing')) return invalid();
  if(passedCount===parts.length){
    const cents=parts.reduce((sum,part)=>sum+Math.round(part.totalScore!*100),0);
    return {state:'complete',parts,passedCount,nextPart:null,proposedAverage:Math.round(cents/parts.length)/100};
  }
  const next=parts[firstUnpassed];
  const reviewRequired=next.state==='failed'||next.state==='unverified'||['CANCELLED','EXPIRED'].includes(byPart.get(next.number)?.status??'');
  const nextPart=next.state==='missing'&&evaluateSequentialPart(version,next.number,verifiedHistory).allowed?next.number:null;
  return {state:reviewRequired?'review-required':'incomplete',parts,passedCount,nextPart,proposedAverage:null};
}
