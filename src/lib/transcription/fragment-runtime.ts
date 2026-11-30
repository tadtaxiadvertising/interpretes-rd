import 'server-only';
import {getRawPool} from '@/lib/prisma';
import {validateAction} from '@/lib/auth/actions';
import {createFragmentLedger} from './fragment-ledger';
import {fragmentProcessingEnabled,processStudioFragment} from './fragment-processor';
import {createStudioSourceStorage,loadPrivateStudioSource} from './private-source';
import {getRuntimeTranscriptionManager} from './runtime';
import {withDecodedTranscriptionAudio} from './local-decoder';

// Internal authenticated entry point; not a server action or HTTP route.
// No scheduler invokes it. The manifest must remain owned and unexpired.
export async function processOneAuthenticatedStudioFragment(id:string,language:string,signal?:AbortSignal){
  const env={...process.env};
  if(!fragmentProcessingEnabled(env))return {status:'disabled' as const};
  const auth=await validateAction('admin');
  if('error' in auth||auth.user.role!=='admin')return {status:'blocked' as const};
  const actor={userId:auth.user.userId,role:'admin' as const};
  const db=getRawPool();
  const {storage,projectUrl}=createStudioSourceStorage(signal,env);
  return processStudioFragment({
    ledger:createFragmentLedger(db),
    load:(owner,sourceId,requestSignal)=>loadPrivateStudioSource(db,storage,projectUrl,owner,sourceId,env,requestSignal),
    authorize:async(owner,sourceId,sha256)=>{
      if(!fragmentProcessingEnabled(process.env))return false;
      const result=await db.query(`SELECT 1 FROM transcription_private.studio_sources
        WHERE id=$1 AND owner_id=$2 AND sha256=$3 AND status='READY' AND synthetic_confirmed
        AND expires_at>statement_timestamp()+interval '5 minutes'`,[sourceId,owner.userId,sha256]);
      return result.rowCount===1;
    },
    manager:()=>getRuntimeTranscriptionManager(env),
    decode:withDecodedTranscriptionAudio,
  },actor,id,language,env,signal);
}
