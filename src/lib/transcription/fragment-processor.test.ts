// @vitest-environment node
import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {processStudioFragment} from './fragment-processor';
import {TranscriptionError} from './groq';
import {planTranscriptionChunks} from './chunk-plan';

const actor={role:'admin',userId:'admin-fixture'};
const id='11111111-1111-4111-8111-111111111111';
const batchId='22222222-2222-4222-8222-222222222222';
const env={TRANSCRIPTION_ENABLED:'true',TRANSCRIPTION_WORKER_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true',GROQ_FREE_TIER_CONFIRMED:'true',GROQ_EXTERNAL_AUDIO_APPROVED:'true',TRANSCRIPTION_PRIVATE_SOURCE_ENABLED:'true',TRANSCRIPTION_FRAGMENT_PROCESSOR_ENABLED:'true'};
const sourceBytes=new Uint8Array([1,2,3,4]);
const sha256=createHash('sha256').update(sourceBytes).digest('hex');
const pcmBytes=new Uint8Array(60*16000*2);
const pcm=new Blob([pcmBytes]);
const plan=planTranscriptionChunks(60*16000,30);
const lease={batchId,index:1,token:'33333333-3333-4333-8333-333333333333',startSample:480000,endSample:960000,model:'whisper-large-v3-turbo' as const,language:'auto'};
const result={provider:'groq',text:'synthetic fixture',segments:[{start:0,end:1,text:'synthetic fixture'}]};
function setup(){
  const ledger={create:vi.fn().mockResolvedValue(batchId),claim:vi.fn().mockResolvedValue(lease),confirmDispatch:vi.fn().mockResolvedValue(true),complete:vi.fn().mockResolvedValue(true),deferLocalQuota:vi.fn().mockResolvedValue(true),requireReview:vi.fn().mockResolvedValue(true),reconstruct:vi.fn()};
  const load=vi.fn().mockResolvedValue({audio:new Blob([sourceBytes]),format:'wav',sha256});
  const authorize=vi.fn().mockResolvedValue(true);
  const transcribe=vi.fn().mockResolvedValue(result);
  const manager=vi.fn().mockResolvedValue({transcribe});
  const decode:Parameters<typeof processStudioFragment>[0]['decode']=async(_audio,_format,consume)=>consume({pcm,plan});
  return {deps:{ledger,load,authorize,manager,decode},ledger,load,authorize,transcribe,manager};
}
describe('authenticated Studio fragment processing',()=>{
  it('does not load audio when disabled or caller is not an admin',async()=>{
    const s=setup();
    expect(await processStudioFragment(s.deps,actor,id,'auto',{})).toEqual({status:'disabled'});
    expect(await processStudioFragment(s.deps,{...actor,role:'candidate'},id,'auto',env)).toEqual({status:'blocked'});
    expect(s.load).not.toHaveBeenCalled();
  });
  it('dispatches only the claimed fragment and records its result',async()=>{
    const s=setup();
    expect(await processStudioFragment(s.deps,actor,id,'auto',env)).toEqual({status:'completed',batchId});
    expect(s.ledger.create).toHaveBeenCalledWith({kind:'audio_studio',id,sha256,pcmSha256:createHash('sha256').update(pcmBytes).digest('hex'),language:'auto',model:'whisper-large-v3-turbo'},plan);
    expect(s.transcribe).toHaveBeenCalledTimes(1);
    const [input,seconds]=s.transcribe.mock.calls[0];
    expect(input.filename).toBe('chunk-002.wav');
    expect(input.audio.size).toBe(960044);
    expect(seconds).toBe(30);
    expect(s.authorize).toHaveBeenCalledTimes(2);
    expect(s.ledger.complete).toHaveBeenCalledWith(lease,result,'groq');
  });
  it('does not dispatch a completed or blocked batch with no claim',async()=>{
    const s=setup();s.ledger.claim.mockResolvedValue(null);
    expect(await processStudioFragment(s.deps,actor,id,'auto',env)).toEqual({status:'idle',batchId});
    expect(s.transcribe).not.toHaveBeenCalled();
  });
  it('blocks a stale lease before dispatch',async()=>{
    const s=setup();s.ledger.confirmDispatch.mockResolvedValue(false);
    expect(await processStudioFragment(s.deps,actor,id,'auto',env)).toEqual({status:'review_required',batchId});
    expect(s.transcribe).not.toHaveBeenCalled();
  });
  it('defers only proven local quota denial',async()=>{
    const s=setup();s.transcribe.mockRejectedValue(new TranscriptionError('all_local_quotas_exhausted'));
    expect(await processStudioFragment(s.deps,actor,id,'auto',env)).toEqual({status:'deferred',batchId});
    expect(s.ledger.deferLocalQuota).toHaveBeenCalledWith(lease);
    expect(s.ledger.requireReview).not.toHaveBeenCalled();
  });
  it('does not retry provider quota or uncertain transport errors',async()=>{
    for(const error of [new TranscriptionError('quota_exhausted',429),new Error('transport fixture')]){
      const s=setup();s.transcribe.mockRejectedValue(error);
      expect(await processStudioFragment(s.deps,actor,id,'auto',env)).toEqual({status:'review_required',batchId});
      expect(s.transcribe).toHaveBeenCalledTimes(1);
      expect(s.ledger.deferLocalQuota).not.toHaveBeenCalled();
      expect(s.ledger.requireReview).toHaveBeenCalledWith(lease);
    }
  });
  it('blocks changed source bytes and lost authorization before sending',async()=>{
    const s=setup();s.load.mockResolvedValue({audio:new Blob(['changed']),format:'wav',sha256});
    await expect(processStudioFragment(s.deps,actor,id,'auto',env)).rejects.toMatchObject({code:'source_revision_changed'});
    expect(s.ledger.claim).not.toHaveBeenCalled();
    const t=setup();t.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await processStudioFragment(t.deps,actor,id,'auto',env)).toEqual({status:'review_required',batchId});
    expect(t.transcribe).not.toHaveBeenCalled();
  });
  it('queues concurrent callers instead of blocking the second fragment',async()=>{
    const s=setup();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    let loads=0;
    s.load.mockImplementation(async()=>{
      loads+=1;
      if(loads===1)await gate;
      return {audio:new Blob([sourceBytes]),format:'wav' as const,sha256};
    });
    const first=processStudioFragment(s.deps,actor,id,'auto',env);
    await new Promise<void>(resolve=>setImmediate(resolve));
    const second=processStudioFragment(s.deps,actor,id,'auto',env);
    expect(s.load).toHaveBeenCalledTimes(1);
    expect(s.transcribe).not.toHaveBeenCalled();
    release();
    expect(await Promise.all([first,second])).toEqual([
      {status:'completed',batchId},{status:'completed',batchId},
    ]);
    expect(s.load).toHaveBeenCalledTimes(2);
    expect(s.transcribe).toHaveBeenCalledTimes(2);
  });
  it('rechecks an aborted signal after waiting for the shared turn',async()=>{
    const s=setup();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    let loads=0;
    s.load.mockImplementation(async()=>{
      loads+=1;
      if(loads===1)await gate;
      return {audio:new Blob([sourceBytes]),format:'wav' as const,sha256};
    });
    const first=processStudioFragment(s.deps,actor,id,'auto',env);
    await new Promise<void>(resolve=>setImmediate(resolve));
    const controller=new AbortController();
    const second=processStudioFragment(s.deps,actor,id,'auto',env,controller.signal);
    controller.abort();
    release();
    expect(await Promise.all([first,second])).toEqual([
      {status:'completed',batchId},{status:'blocked'},
    ]);
    expect(s.load).toHaveBeenCalledTimes(1);
    expect(s.transcribe).toHaveBeenCalledTimes(1);
  });
});
