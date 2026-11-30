'use server';
import { validateAction } from '@/lib/auth/actions';
import { stageGroqCredential } from '@/lib/transcription/credential-vault';

export async function saveStagedGroqCredential(secret:unknown) {
  try {
    const auth=await validateAction('admin');
    if('error' in auth) return 'unauthorized' as const;
    return await stageGroqCredential(secret);
  } catch { return 'unavailable' as const; }
}
