// Isolated recovery rehearsal; only an explicitly approved GitHub-hosted job.
// No service startup, deployment, registry write or production connection.
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { inspectRecoveryReceipt } from './recovery-receipt-evidence.mjs';
import { inspectRecoveryRegistry, readEvidence } from './recovery-registry-manifest.mjs';

const result = (status, manifestVisible=false, imagePulled=false) => Object.freeze({
  status, manifestVisible, imagePulled,
  offlineIdentityVerified:status==='ISOLATED_IMAGE_REVIEW_ONLY',
  applicationStarted:false, compatibilityVerified:false, provenanceVerified:false,
  deploymentAuthorized:false, rollbackAuthorized:false,
});
const imageId = value => typeof value==='string' && value.length===71 &&
  value.startsWith('sha256:') && !/[^a-f0-9]/.test(value.slice(7));
const validContext = env => env.GITHUB_ACTIONS==='true' &&
  env.RUNNER_ENVIRONMENT==='github-hosted' &&
  env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
  env.GITHUB_REF==='refs/heads/main' &&
  env.GITHUB_REPOSITORY==='tadtaxiadvertising/interpretes-rd' &&
  env.RECOVERY_REHEARSAL_APPROVED==='true' &&
  !env.DOCKER_HOST && !env.DOCKER_CONTEXT && !env.DOCKER_TLS_VERIFY && !env.DOCKER_CERT_PATH;

export function rehearseRecoveryImage(receipt, expected, env=process.env, run=spawnSync) {
  let visible=false, pulled=false;
  try {
    if (!validContext(env) || expected?.repository!==env.GITHUB_REPOSITORY ||
        inspectRecoveryReceipt(receipt,expected).status!=='REVIEW_ONLY') return result('UNRESOLVED');
    // No credential-bearing environment variables passed to the Docker command.
    const clientEnv={PATH:env.PATH,HOME:env.HOME,DOCKER_CONFIG:env.DOCKER_CONFIG};
    const command=(args,timeout=15000)=> {
      const response=run('docker',args,{env:clientEnv,encoding:'utf8',timeout,
        maxBuffer:1024*1024,shell:false,stdio:['ignore','pipe','pipe']});
      if (!response || response.error || response.signal || response.status!==0) throw new Error('CLIENT_FAILED');
      return response.stdout;
    };
    // Explicit default local Docker socket; never contact a remote daemon.
    const local=(args,timeout)=>command(['--host','unix:///var/run/docker.sock',...args],timeout);
    const registry=inspectRecoveryRegistry(receipt,expected,(_command,args)=>{
      return {status:0,stdout:local(args)};
    });
    if (!registry.manifestLookupVerified) return result('UNRESOLVED');
    visible=true;
    const reference='ghcr.io/'+expected.repository+'-'+expected.component+'@'+expected.digest;
    local(['pull','--platform','linux/amd64',reference],600000);
    pulled=true;
    const metadata=JSON.parse(local(['image','inspect','--format','{{json .}}',reference]));
    if (!imageId(metadata?.Id) || metadata.Os!=='linux' || metadata.Architecture!=='amd64' ||
        !Array.isArray(metadata.RepoDigests) || !metadata.RepoDigests.includes(reference) ||
        metadata.Config?.User!==({frontend:'nextjs',api:'apiuser',worker:'worker'})[expected.component] ||
        (metadata.Config?.Volumes != null && Object.keys(metadata.Config.Volumes).length!==0) ||
        metadata.Config?.Labels?.['org.opencontainers.image.revision']!==expected.buildId ||
        metadata.Config?.Labels?.['org.opencontainers.image.source']!=='https://github.com/'+expected.repository)
      return result('UNRESOLVED',visible,pulled);
    // Pin the exact inspected local image ID. Override ENTRYPOINT and disable
    // the image healthcheck as well as networking; no mounts or secrets.
    const args=['run','--rm','--pull=never','--network','none','--read-only','--no-healthcheck',
      '--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=128',
      '--memory=512m','--cpus=1','--user','1001:1001',
      '-e','GIT_SHA=0000000000000000000000000000000000000000',
      '-e','DATABASE_URL=','-e','NEXT_PUBLIC_SUPABASE_URL=','-e','SUPABASE_SERVICE_ROLE_KEY=',
      '-e','JWT_SECRET=','-e','EXPECTED_BUILD_SHA='+expected.buildId,
      '--entrypoint','node',metadata.Id];
    if (expected.component==='worker') {
      const output=JSON.parse(local([...args,'/app/dist/worker-build-identity.mjs'],60000));
      if (output?.component!=='worker' || output.status!=='VERIFIED_LOCAL' ||
          output.buildId!==expected.buildId || !imageId('sha256:'+output.bundleSha256))
        return result('UNRESOLVED',visible,pulled);
    } else {
      const output=local([...args,'/opt/interpreters-image-identity.mjs','verify',expected.component],60000);
      if (output.trim()!=='Offline component identity confirmed.') return result('UNRESOLVED',visible,pulled);
    }
    return result('ISOLATED_IMAGE_REVIEW_ONLY',visible,pulled);
  } catch { return result('UNRESOLVED',visible,pulled); }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let evidence=result('UNRESOLVED');
  try {
    if (process.argv.length===5 && process.argv[2]==='--rehearse-isolated-image' && validContext(process.env))
      evidence=rehearseRecoveryImage(readEvidence(process.argv[3]),readEvidence(process.argv[4]));
  } catch { /* fixed diagnostic */ }
  console.log(JSON.stringify(evidence));
  if (!evidence.offlineIdentityVerified) process.exitCode=78;
}
