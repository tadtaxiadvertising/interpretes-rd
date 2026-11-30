import 'server-only';
import prisma from '@/lib/prisma';
import { vaultCanStage } from './credential-vault';
import { openGroqCredential, validVaultMasterKey } from './credential-crypto';
import { probeGroqModels } from './groq-probe';
import { TranscriptionError } from './groq';

type Env=Record<string,string|undefined>;
type SelectionStatus='selected'|'not_selected'|'disabled'|'unavailable';
function audioModel(env:Env){
  const model=env.GROQ_TRANSCRIPTION_MODEL??'whisper-large-v3-turbo';
  return model==='whisper-large-v3-turbo'||model==='whisper-large-v3'?model:null;
}
export function canSelectVaultCredential(env:Env){
  return vaultCanStage(env)&&env.TRANSCRIPTION_VAULT_PROBE_ENABLED==='true'&&
    env.TRANSCRIPTION_FREE_ONLY==='true'&&env.GROQ_FREE_TIER_CONFIRMED==='true'&&
    validVaultMasterKey(env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)&&audioModel(env)!==null;
}
export async function selectVaultCredential(env:Env=process.env,fetcher:typeof fetch=fetch):Promise<'selected'|'blocked'|'verification_failed'|'conflict'|'unavailable'>{
  if(!canSelectVaultCredential(env))return 'blocked';
  const model=audioModel(env)!;
  try {
    const [row]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT revision::text,sealed_key FROM transcription_private.provider_credentials WHERE provider='groq'
    `;
    if(!row)return 'blocked';
    const key=openGroqCredential(row.sealed_key,row.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    if(!key)return 'blocked';
    const probe=await probeGroqModels(key,fetcher);
    if(probe.status!=='accepted'||!probe.models.includes(model))return 'verification_failed';
    const count=await prisma.$executeRaw`
      WITH current_credential AS (
        SELECT provider,revision FROM transcription_private.provider_credentials
        WHERE provider='groq' AND revision=${row.revision}::uuid AND sealed_key=${row.sealed_key}
        FOR UPDATE
      )
      INSERT INTO transcription_private.provider_selection(provider,credential_revision,verified_model)
      SELECT provider,revision,${model} FROM current_credential
      ON CONFLICT(provider) DO UPDATE SET credential_revision=EXCLUDED.credential_revision,
        verified_model=EXCLUDED.verified_model,verified_at=statement_timestamp()
      WHERE transcription_private.provider_selection.credential_revision=EXCLUDED.credential_revision
    `;
    return count===1?'selected':'conflict';
  } catch{return 'unavailable';}
}

// Explicit source only. No automatic fallback on DB errors or missing proof.
// Read on each runtime composition, not a cached credential.
export async function resolveGroqRuntimeEnv(env:Env=process.env):Promise<Env>{
  const source=env.TRANSCRIPTION_CREDENTIAL_SOURCE??'environment';
  if(source==='environment')return env;
  if(source!=='vault'||env.TRANSCRIPTION_VAULT_ENABLED!=='true'||
     env.TRANSCRIPTION_FREE_ONLY!=='true'||env.GROQ_FREE_TIER_CONFIRMED!=='true'||
     !validVaultMasterKey(env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)||!audioModel(env))
    throw new TranscriptionError('vault_selection_blocked');
  try{
    const [row]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT c.revision::text,c.sealed_key FROM transcription_private.provider_credentials c
      JOIN transcription_private.provider_selection s ON s.provider=c.provider AND s.credential_revision=c.revision
      WHERE c.provider='groq' AND s.verified_model=${audioModel(env)}
    `;
    const secret=row&&openGroqCredential(row.sealed_key,row.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    if(!secret)throw new TranscriptionError('vault_selection_required');
    return {...env,GROQ_API_KEY:secret};
  }catch(error){
    if(error instanceof TranscriptionError)throw error;
    throw new TranscriptionError('vault_selection_unavailable');
  }
}
export async function inspectVaultSelection(env:Env=process.env):Promise<SelectionStatus>{
  if(env.TRANSCRIPTION_VAULT_ENABLED!=='true')return 'disabled';
  try{
    await resolveGroqRuntimeEnv({...env,TRANSCRIPTION_CREDENTIAL_SOURCE:'vault'});
    return 'selected';
  }catch(error){
    return error instanceof TranscriptionError&&error.code==='vault_selection_required'?'not_selected':'unavailable';
  }
}
