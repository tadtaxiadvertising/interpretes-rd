// Hosted, manually approved, local-only preflight; never starts applications.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { planComponentCompatibility } from './component-compatibility-plan.mjs';
import { verifyLocalImageIdentity } from './recovery-image-rehearsal.mjs';
import { readEvidence } from './recovery-registry-manifest.mjs';

const repository='tadtaxiadvertising/interpretes-rd';
const components=['frontend','api','worker'];
const result=(status,verified=0,cases=[])=>Object.freeze({
  status,verifiedImages:verified,requiredImages:6,
  cases:Object.freeze(cases),functionalChecksExecuted:0,
  applicationStarted:false,compatibilityVerified:false,provenanceVerified:false,
  deploymentAuthorized:false,rollbackAuthorized:false,
});
const validContext=env=>env.GITHUB_ACTIONS==='true'&&
  env.RUNNER_ENVIRONMENT==='github-hosted'&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&
  env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_REPOSITORY===repository&&
  env.COMPATIBILITY_PREFLIGHT_APPROVED==='true'&&
  !env.DOCKER_HOST&&!env.DOCKER_CONTEXT&&!env.DOCKER_TLS_VERIFY&&!env.DOCKER_CERT_PATH;

export function preflightComponentCompatibility(input,env=process.env,run=spawnSync){
  let verified=0;
  try{
    if(!validContext(env))return result('UNRESOLVED');
    const plan=planComponentCompatibility(input);
    if(plan.status!=='PLAN_ONLY'||env.COMPATIBILITY_APPROVED_SCOPE!==plan.scopeId)
      return result('UNRESOLVED');
    const clientEnv={PATH:env.PATH,HOME:env.HOME,DOCKER_CONFIG:env.DOCKER_CONFIG};
    const local=(args,timeout=15000)=>{
      // verifyLocalImageIdentity has only inspect and offline run commands.
      // Independently reject all other commands, especially pulls/builds.
      if(!(args[0]==='image'&&args[1]==='inspect')&&
         !(args[0]==='run'&&args.includes('--pull=never')&&args.includes('--network')&&
           args[args.indexOf('--network')+1]==='none'))throw Error('UNSUPPORTED_COMMAND');
      const r=run('docker',['--host','unix:///var/run/docker.sock',...args],{
        env:clientEnv,encoding:'utf8',timeout,maxBuffer:1024*1024,killSignal:'SIGKILL',
        shell:false,stdio:['ignore','pipe','pipe'],
      });
      if(!r||r.error||r.signal||r.status!==0)throw Error('CLIENT_FAILED');
      return r.stdout;
    };
    const observed=new Map();
    const ids=new Set();
    // Verify every distinct digest once. Any missing or invalid image
    // blocks the whole plan, with no partial executable case list.
    for(const c of plan.combinations){
      for(const component of components){
        const target=c.targets[component];
        if(observed.has(target.reference))continue;
        const imageId=verifyLocalImageIdentity(
          {repository,component,buildId:target.buildId},target.reference,local);
        if(!imageId||ids.has(imageId))return result('UNRESOLVED',verified);
        ids.add(imageId);
        observed.set(target.reference,imageId);
        verified++;
      }
    }
    if(verified!==6)return result('UNRESOLVED',verified);
    const cases=plan.combinations.map(c=>Object.freeze({
      planId:c.planId,scopeId:plan.scopeId,schemaDigest:plan.schemaDigest,configDigest:plan.configDigest,
      selection:c.selection,
      targets:Object.freeze(Object.fromEntries(components.map(component=>{
        const t=c.targets[component];
        return [component,Object.freeze({...t,localImageId:observed.get(t.reference)})];
      }))),
    }));
    return result('LOCAL_PREFLIGHT_ONLY',verified,cases);
  }catch{return result('UNRESOLVED',verified);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let evidence=result('UNRESOLVED');
  try{
    if(process.argv.length===4&&process.argv[2]==='--preflight-local-images'&&validContext(process.env))
      evidence=preflightComponentCompatibility(readEvidence(process.argv[3]));
  }catch{/* fixed diagnostic */}
  // This CLI intentionally does not print a partial case list on failure.
  console.log(JSON.stringify(evidence));
  if(evidence.status!=='LOCAL_PREFLIGHT_ONLY')process.exitCode=78;
}
