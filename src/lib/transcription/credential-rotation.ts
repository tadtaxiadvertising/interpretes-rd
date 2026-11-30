import 'server-only';
import { randomUUID } from 'node:crypto';
import prisma from '@/lib/prisma';
import { canSelectVaultCredential } from './credential-selection';
import { openGroqCredential, sealGroqCredential, validGroqCredential } from './credential-crypto';
import { probeGroqModels } from './groq-probe';

type Env=Record<string,string|undefined>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function canRotateGroqCredential(env:Env){
  return env.TRANSCRIPTION_VAULT_ROTATION_ENABLED==='true'&&canSelectVaultCredential(env);
}
export async function getGroqRotationRevision(env:Env=process.env):Promise<string|null>{
  if(!canRotateGroqCredential(env))return null;
  try{
    const [row]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT revision::text,sealed_key FROM transcription_private.provider_credentials WHERE provider='groq'
    `;
    return row&&openGroqCredential(row.sealed_key,row.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)?row.revision:null;
  }catch{return null;}
}
// Compare-and-swap against the revision seen by the administrator. Verify
// the replacement before committing; preserve the old key on any failure.
// Rotation invalidates selection and never touches quota records.
export async function rotateGroqCredential(secret:unknown,expectedRevision:unknown,env:Env=process.env,fetcher:typeof fetch=fetch):Promise<'rotated'|'blocked'|'invalid'|'verification_failed'|'conflict'|'unavailable'>{
  if(!canRotateGroqCredential(env))return 'blocked';
  if(!validGroqCredential(secret)||typeof expectedRevision!=='string'||!uuid.test(expectedRevision))return 'invalid';
  const model=env.GROQ_TRANSCRIPTION_MODEL==='whisper-large-v3'?'whisper-large-v3':'whisper-large-v3-turbo';
  try{
    const [current]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT revision::text,sealed_key FROM transcription_private.provider_credentials WHERE provider='groq'
    `;
    if(!current||current.revision!==expectedRevision)return 'conflict';
    const old=openGroqCredential(current.sealed_key,current.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    if(!old)return 'blocked';
    if(old===secret)return 'invalid';
    const probe=await probeGroqModels(secret,fetcher);
    if(probe.status!=='accepted'||!probe.models.includes(model))return 'verification_failed';
    const revision=randomUUID();
    const sealed=sealGroqCredential(secret,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    return await prisma.$transaction(async tx=>{
      const count=await tx.$executeRaw`
        UPDATE transcription_private.provider_credentials SET revision=${revision}::uuid,sealed_key=${sealed}
        WHERE provider='groq' AND revision=${expectedRevision}::uuid AND sealed_key=${current.sealed_key}
      `;
      if(count!==1)return 'conflict' as const;
      await tx.$executeRaw`DELETE FROM transcription_private.provider_selection WHERE provider='groq'`;
      return 'rotated' as const;
    });
  }catch{return 'unavailable';}
}
