import type { RoleplayStatus } from '@prisma/client';
import { calculateRoleplayScore, isDimensionScore, ROLEPLAY_DIMENSIONS, type RoleplayScoreInput } from './scoring';
import { getBilingualOpeningState } from './bilingual-opening';
import { OPENING_CRITERIA } from './bilingual-opening-rubric';

/**
 * Experimental pure verifier; not connected to publication or recruitment.
 * Only call with trusted, session-owned rows from a consistent server read.
 * A future adapter must convert persisted decimal fields losslessly; browser
 * input, candidate resultRoleplay and mutable UI summaries are not evidence.
 */
export type SequentialQaEvidence = {
  sessionId:string;
  status:RoleplayStatus;
  qaScoreId:number|null;
  evaluatorId:string|null;
  evaluatedAt:Date|null;
  score: {
    id:number;
    productionLogId:number|null;
    dimensions:Record<(typeof ROLEPLAY_DIMENSIONS)[number],number|null>;
    criticalError:boolean|null;
    totalScore:number|null;
  }|null;
  opening:{
    required:boolean|null;
    recording:{sourceAudioPath:string;durationSec:number;confirmedAt:Date}|null;
    review:{sessionId:string;reviewerId:string;criteria:Record<string,unknown>}|null;
  }|null;
};

export type SequentialQaVerification =
  | {verdict:'passed'|'failed';totalScore:number}
  | {verdict:'unknown';reason:'not-evaluated'|'missing-qa'|'invalid-score'|'score-mismatch'|'opening-unverified'};

export function verifySequentialQaEvidence(evidence:SequentialQaEvidence):SequentialQaVerification {
  if(!['EVALUATED','PASSED','FAILED'].includes(evidence.status)) return {verdict:'unknown',reason:'not-evaluated'};
  const {score,opening}=evidence;
  if(!evidence.sessionId||!evidence.evaluatorId?.trim()||
      !(evidence.evaluatedAt instanceof Date)||!Number.isFinite(evidence.evaluatedAt.getTime())||
      !score||!Number.isSafeInteger(evidence.qaScoreId)||(evidence.qaScoreId??0)<1||
      score.id!==evidence.qaScoreId||score.productionLogId!==null) return {verdict:'unknown',reason:'missing-qa'};
  if(typeof score.criticalError!=='boolean'||typeof score.totalScore!=='number'||
      !Number.isFinite(score.totalScore)||score.totalScore<0||score.totalScore>100||
      !ROLEPLAY_DIMENSIONS.every(dimension=>isDimensionScore(score.dimensions[dimension]))) return {verdict:'unknown',reason:'invalid-score'};
  const canonical=calculateRoleplayScore({...score.dimensions,criticalError:score.criticalError} as RoleplayScoreInput);
  // Persisted Decimal(5,2) dimensions can differ from the original input.
  // Never round away a mismatch or infer a pass from incomplete evidence.
  if(canonical.totalScore!==score.totalScore||
      (evidence.status==='PASSED'&&!canonical.passed)||
      (evidence.status==='FAILED'&&canonical.passed)) return {verdict:'unknown',reason:'score-mismatch'};
  if(!opening||typeof opening.required!=='boolean') return {verdict:'unknown',reason:'opening-unverified'};
  if(opening.required){
    if(getBilingualOpeningState(evidence.sessionId,true,opening.recording)!=='confirmed'||
        !opening.review||opening.review.sessionId!==evidence.sessionId||
        opening.review.reviewerId!==evidence.evaluatorId||
        !OPENING_CRITERIA.every(({key})=>typeof opening.review!.criteria[key]==='boolean')) return {verdict:'unknown',reason:'opening-unverified'};
  }
  // The active evaluation stores the opening rubric separately; no new
  // pass/fail weighting or all-yes requirement is introduced here.
  return {verdict:canonical.passed?'passed':'failed',totalScore:canonical.totalScore};
}
