'use server';
import { validateAction } from '@/lib/auth/actions';
import { rotateGroqCredential } from '@/lib/transcription/credential-rotation';
import { selectVaultCredential } from '@/lib/transcription/credential-selection';
import { stageGroqCredential, probeStagedGroqCredential } from '@/lib/transcription/credential-vault';

export async function saveStagedGroqCredential(secret:unknown) {
  try {
    const auth=await validateAction('admin');
    if('error' in auth) return 'unauthorized' as const;
    return await stageGroqCredential(secret);
  } catch { return 'unavailable' as const; }
}

let probing=false;
let nextProbeAt=0;
// Per-process throttle, not a distributed provider quota. Only metadata GET.
export async function testStagedGroqCredential() {
  try {
    const auth=await validateAction('admin');
    if('error' in auth)return {status:'unauthorized'} as const;
    if(probing||Date.now()<nextProbeAt)return {status:'rate_limited'} as const;
    probing=true;
    nextProbeAt=Date.now()+60_000;
    try {return await probeStagedGroqCredential();}
    finally {probing=false;}
  } catch {return {status:'unavailable'} as const;}
}

export async function selectStagedGroqCredential(){
  try {
    const auth=await validateAction('admin');
    if('error' in auth)return 'unauthorized' as const;
    if(probing||Date.now()<nextProbeAt)return 'rate_limited' as const;
    probing=true;nextProbeAt=Date.now()+60_000;
    try{return await selectVaultCredential();}
    finally{probing=false;}
  }catch{return 'unavailable' as const;}
}

export async function replaceStagedGroqCredential(secret:unknown,expectedRevision:unknown){
  try {
    const auth=await validateAction('admin');
    if('error' in auth)return 'unauthorized' as const;
    if(probing||Date.now()<nextProbeAt)return 'rate_limited' as const;
    probing=true;nextProbeAt=Date.now()+60_000;
    try{return await rotateGroqCredential(secret,expectedRevision);}
    finally{probing=false;}
  }catch{return 'unavailable' as const;}
}
