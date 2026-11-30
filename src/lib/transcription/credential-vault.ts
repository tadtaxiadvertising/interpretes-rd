import 'server-only';
import { randomUUID } from 'node:crypto';
import prisma from '@/lib/prisma';
import { validVaultMasterKey, validGroqCredential, sealGroqCredential, openGroqCredential } from './credential-crypto';

import { probeGroqModels, type GroqProbeResult } from './groq-probe';

type Env=Record<string,string|undefined>;
export type VaultStatus='disabled'|'key_missing'|'empty'|'staged'|'recovery_required'|'unavailable';
export function vaultCanStage(env:Env):boolean {
  return env.TRANSCRIPTION_VAULT_ENABLED==='true' &&
    ['TRANSCRIPTION_ENABLED','TRANSCRIPTION_WORKER_ENABLED','TRANSCRIPTION_STUDIO_PILOT_ENABLED','TRANSCRIPTION_TEXT_ENABLED'].every(key=>env[key]!=='true');
}
export async function inspectGroqVault(env:Env=process.env):Promise<VaultStatus> {
  if(env.TRANSCRIPTION_VAULT_ENABLED!=='true') return 'disabled';
  if(!validVaultMasterKey(env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)) return 'key_missing';
  try {
    const [row]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT revision::text,sealed_key FROM transcription_private.provider_credentials WHERE provider='groq'
    `;
    if(!row) return 'empty';
    return openGroqCredential(row.sealed_key,row.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)?'staged':'recovery_required';
  } catch { return 'unavailable'; }
}
// First-write only: preserve existing ciphertext, including when the key is lost.
// Does not select, activate, test or replace credentials.
export async function stageGroqCredential(secret:unknown,env:Env=process.env):Promise<'saved'|'already_staged'|'blocked'|'invalid'|'unavailable'> {
  if(!vaultCanStage(env)||!validVaultMasterKey(env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY)) return 'blocked';
  if(!validGroqCredential(secret)) return 'invalid';
  try {
    const revision=randomUUID();
    const sealed=sealGroqCredential(secret,revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    const count=await prisma.$executeRaw`
      INSERT INTO transcription_private.provider_credentials(provider,revision,sealed_key)
      VALUES ('groq',${revision}::uuid,${sealed}) ON CONFLICT(provider) DO NOTHING
    `;
    return count===1?'saved':'already_staged';
  } catch { return 'unavailable'; }
}

// Explicit metadata-only probe of the staged key. No runtime activation or
// persistence of a successful result; current billing remains unverified.
export async function probeStagedGroqCredential(env:Env=process.env,fetcher:typeof fetch=fetch):Promise<GroqProbeResult> {
  if(!vaultCanStage(env)||env.TRANSCRIPTION_VAULT_PROBE_ENABLED!=='true'||
     env.TRANSCRIPTION_FREE_ONLY!=='true'||env.GROQ_FREE_TIER_CONFIRMED!=='true'||
     !validVaultMasterKey(env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY))return {status:'blocked'};
  try {
    const [row]=await prisma.$queryRaw<{revision:string;sealed_key:string}[]>`
      SELECT revision::text,sealed_key FROM transcription_private.provider_credentials WHERE provider='groq'
    `;
    if(!row)return {status:'blocked'};
    const secret=openGroqCredential(row.sealed_key,row.revision,env.TRANSCRIPTION_VAULT_ENCRYPTION_KEY);
    if(!secret)return {status:'blocked'};
    return await probeGroqModels(secret,fetcher);
  } catch {return {status:'unavailable'};}
}
