import { describe, expect, it } from 'vitest';
import { clearUploadRecovery, readUploadRecovery, readActiveUploadRecovery, saveUploadRecovery, UPLOAD_RECOVERY_KEY, type UploadRecovery } from './reload-upload-recovery';
const now = 1700000000000;
const record: UploadRecovery = {userId:'user',sessionId:'session',scenarioId:'scenario',path:'responses/session/scenario/11111111-1111-4111-8111-111111111111.webm',size:123,durationSec:3,createdAt:now};
function fixture(){
  const entries = new Map<string,string>();
  return { entries, getItem:(key:string)=>entries.get(key)??null, setItem:(key:string,value:string)=>{entries.set(key,value);}, removeItem:(key:string)=>{entries.delete(key);} };
}
describe('tab upload recovery',()=>{
  it('round trips only the exact identity and scope within TTL',()=>{
    const s=fixture();saveUploadRecovery(s,record,now);
    expect(readUploadRecovery(s,'user','session','scenario',now+1000)).toEqual(record);
    for(const [u,se,sc] of [['other','session','scenario'],['user','other','scenario'],['user','session','other']]){
      expect(readUploadRecovery(s,u,se,sc,now)).toBeNull();
    }
    expect(readUploadRecovery(s,null,'session','scenario',now)).toBeNull();
    expect(readUploadRecovery(s,'user','session','scenario',now+1800001)).toBeNull();
    expect(s.entries.size).toBe(0);
  });
  it('rejects extra fields, invalid metadata and unrelated object paths',()=>{
    for(const bad of [{...record,token:'secret'},{...record,size:0},{...record,size:16*1024*1024},{...record,durationSec:301},{...record,createdAt:now+1},{...record,path:record.path.replace('/scenario/','/foreign/')}]){
      const s=fixture();s.setItem(UPLOAD_RECOVERY_KEY,JSON.stringify(bad));
      expect(readUploadRecovery(s,'user','session','scenario',now)).toBeNull();
    }
  });
  it('does not clear another scope or a different pending path',()=>{
    const s=fixture();const fresh={...record,createdAt:Date.now()};saveUploadRecovery(s,fresh);
    clearUploadRecovery(s,'other','session','scenario');
    clearUploadRecovery(s,'user','session','scenario','another.webm');
    expect(s.entries.size).toBe(1);
    clearUploadRecovery(s,'user','session','scenario',fresh.path);
    expect(s.entries.size).toBe(0);
  });
  it('fails safely when storage is unavailable or malformed',()=>{
    const s=fixture();s.setItem(UPLOAD_RECOVERY_KEY,'{');
    expect(readUploadRecovery(s,'user','session','scenario',now)).toBeNull();
    const unavailable={getItem:()=>{throw Error();},setItem:()=>{throw Error();},removeItem:()=>{throw Error();}};
    expect(readUploadRecovery(unavailable,'user','session','scenario',now)).toBeNull();
    expect(()=>saveUploadRecovery(unavailable,record,now)).not.toThrow();
    expect(()=>clearUploadRecovery(unavailable,'user','session','scenario')).not.toThrow();
  });
});

describe('recovery after authoritative opening refresh', () => {
  const active = {id:'session', status:'IN_PROGRESS', currentScenarioIndex:0,
    scenarios:[{id:'scenario', responses:[] as unknown[]}]};
  it('offers a scoped hint only when opening is unlocked and the response is absent', () => {
    const s=fixture();saveUploadRecovery(s,record,now);
    expect(readActiveUploadRecovery(s,'user','session',active,0,now)).toEqual(record);
    expect(readActiveUploadRecovery(s,'user','session',{...active,openingPlaybackLocked:false},0,now)).toEqual(record);
  });
  it('does not offer recovery through a locked opening or a stale stage', () => {
    const s=fixture();saveUploadRecovery(s,record,now);
    for(const session of [
      {...active,openingPlaybackLocked:true},
      {...active,id:'foreign'},
      {...active,status:'INVITED'},
      {...active,status:'SUBMITTED'},
      {...active,status:'CANCELLED'},
      {...active,status:'EXPIRED'},
      {...active,currentScenarioIndex:1},
      {...active,scenarios:[]},
      {...active,scenarios:[{id:'scenario'}]},
      {...active,scenarios:[{id:'scenario',responses:[{sourceAudioUrl:null}]}]},
      {...active,scenarios:[{id:'foreign',responses:[]}]},
    ]) expect(readActiveUploadRecovery(s,'user','session',session,0,now)).toBeNull();
    expect(readActiveUploadRecovery(s,'user','session',active,-1,now)).toBeNull();
    expect(readActiveUploadRecovery(s,'other','session',active,0,now)).toBeNull();
    expect(readActiveUploadRecovery(s,'user','session',null,0,now)).toBeNull();
    expect(s.entries.size).toBe(1);
  });
  it('does not restore an expired hint after opening completes', () => {
    const s=fixture();saveUploadRecovery(s,record,now);
    expect(readActiveUploadRecovery(s,'user','session',active,0,now+1800001)).toBeNull();
    expect(s.entries.size).toBe(0);
  });
});
