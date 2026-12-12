// Pure, offline plan. No image pulls, application execution or authorization.
import { createHash } from 'node:crypto';
import { inspectRecoveryReceipt } from './recovery-receipt-evidence.mjs';
import { inspectComponentCompatibilityMatrix } from './component-image-compatibility-evidence.mjs';

const components=Object.freeze(['frontend','api','worker']);
const versions=Object.freeze(['previous','candidate']);
const repository='tadtaxiadvertising/interpretes-rd';
const digest=value=>typeof value==='string' && /^sha256:[a-f0-9]{64}$/.test(value) && value.length===71;
const exactSha=value=>typeof value==='string' && value.length===40 && !/[^a-f0-9]/.test(value);
const blocked=()=>Object.freeze({status:'UNRESOLVED',planned:0,required:8,combinations:Object.freeze([]),functionalChecksExecuted:0,provenanceVerified:false,deploymentAuthorized:false,rollbackAuthorized:false});
function exactRecord(value,keys){
  if(!value||typeof value!=='object'||Object.getPrototypeOf(value)!==Object.prototype)return false;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length===keys.length&&keys.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],'value')&&descriptors[k].enumerable);
}
function hash(value){return createHash('sha256').update(JSON.stringify(value)).digest('hex');}

/** The independently reviewed expected records must NOT be derived from
 * the receipts. This function checks structure and cohort agreement only. */
export function planComponentCompatibility(input){
  try{
    if(!exactRecord(input,['previousSha','candidateSha','schemaDigest','configDigest','images'])||
      !exactSha(input.previousSha)||!exactSha(input.candidateSha)||input.previousSha===input.candidateSha||
      !digest(input.schemaDigest)||!digest(input.configDigest)||!exactRecord(input.images,components))return blocked();
    const entries=[];
    const seenDigests=new Set();
    for(const component of components){
      const pair=input.images[component];
      if(!exactRecord(pair,versions))return blocked();
      for(const version of versions){
        const entry=pair[version];
        if(!exactRecord(entry,['receipt','expected'])||inspectRecoveryReceipt(entry.receipt,entry.expected).status!=='REVIEW_ONLY')return blocked();
        const e=entry.expected;
        if(e.repository!==repository||e.component!==component||
          e.buildId!==(version==='previous'?input.previousSha:input.candidateSha)||
          seenDigests.has(e.digest))return blocked();
        seenDigests.add(e.digest);
        entries.push(Object.freeze({component,version,buildId:e.buildId,imageDigest:e.digest,
          runId:e.runId,runAttempt:e.runAttempt,reference:'ghcr.io/'+repository+'-'+component+'@'+e.digest}));
      }
    }
    const scopeId=hash(['ci-compatibility-plan-v1',repository,input.previousSha,input.candidateSha,
      input.schemaDigest,input.configDigest,entries.map(e=>[e.component,e.version,e.buildId,e.imageDigest,e.runId,e.runAttempt])]);
    const combinations=Object.freeze(Array.from({length:8},(_,i)=>{
      const selected=components.map((component,j)=>entries.find(e=>e.component===component&&e.version===versions[(i>>j)&1]));
      const selection=Object.freeze(Object.fromEntries(selected.map(e=>[e.component,e.version])));
      const observedTargets=Object.freeze(Object.fromEntries(selected.map(e=>[e.component,e])));
      return Object.freeze({planId:hash(['ci-compatibility-case-v1',scopeId,i]),selection,targets:observedTargets});
    }));
    return Object.freeze({status:'PLAN_ONLY',scopeId,schemaDigest:input.schemaDigest,configDigest:input.configDigest,
      environment:'isolated-synthetic',planned:8,required:8,combinations,functionalChecksExecuted:0,
      provenanceVerified:false,deploymentAuthorized:false,rollbackAuthorized:false});
  }catch{return blocked();}
}

// Review the final matrix against an independently supplied plan and approval.
// Never generate PASS claims or accept a scope copied solely from the matrix.
export function inspectPlannedCompatibility(input, approvedScopeId, matrix) {
  const unresolved = () => Object.freeze({
    status: 'UNRESOLVED', completed: 0, required: 8,
    deploymentAuthorized: false, rollbackAuthorized: false,
  });
  try {
    const plan = planComponentCompatibility(input);
    if (plan.status !== 'PLAN_ONLY' || approvedScopeId !== plan.scopeId)
      return unresolved();
    const review = inspectComponentCompatibilityMatrix(matrix);
    if (review.status !== 'REVIEW_ONLY' || matrix.scopeId !== plan.scopeId ||
        matrix.schemaDigest !== plan.schemaDigest || matrix.configDigest !== plan.configDigest ||
        matrix.environment !== plan.environment)
      return unresolved();
    for (const combination of plan.combinations) {
      for (const component of components) {
        const target = combination.targets[component];
        const image = matrix.images[component][combination.selection[component]];
        if (image.component !== target.component || image.buildId !== target.buildId ||
            image.imageDigest !== target.imageDigest) return unresolved();
      }
    }
    return review;
  } catch {
    return unresolved();
  }
}
