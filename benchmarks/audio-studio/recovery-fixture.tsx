import { StrictMode, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@/app/globals.css';
import NewRoleplayForm from '@/app/admin/roleplays/new/NewRoleplayForm';
import { useStudioLocalRecovery } from '@/app/admin/roleplays/studio/useStudioLocalRecovery';
import type { StudioIntervention } from '@/app/admin/roleplays/studio/StudioInterventionCard';
import { planLocalWavParts, prepareLocalWavAssignment } from '@/lib/roleplay-studio/local-wav-assignment';
import { stageLocalWavHandoff, peekLocalWavHandoff, clearStudioHandoff, attachStudioRecoveryLease } from '@/lib/roleplay-studio/assignment-handoff';
import { prepareRoleplayManifestImport } from '@/lib/roleplay-manifest-import';
import { STUDIO_RECOVERY_KEY, createStudioRecovery } from '@/lib/roleplay-studio/recovery';
import { commitRecoverySnapshot } from '@/lib/roleplay-studio/recovery-storage';
import { importLegacyRecoveryCandidate, STUDIO_RECOVERY_CANDIDATE_KEY, STUDIO_RECOVERY_CANDIDATE_LOCK } from '@/lib/roleplay-studio/recovery-migration-candidate';
import { createRecoveryCandidateSession, readRecoveryCandidate } from '@/lib/roleplay-studio/recovery-candidate-session';
import { createRecoveryLeaseSession } from '@/lib/roleplay-studio/recovery-lease-session';
import { advanceProductionTransfer, trackProductionTransfer } from '@/lib/roleplay-studio/production-tracking';
import { acquireRecoveryLease, commitRecoverySnapshotExclusive, STUDIO_RECOVERY_LOCK, type RecoveryLease } from '@/lib/roleplay-studio/recovery-storage-exclusive';

declare global {
  interface Window {
    commitExclusiveRecovery: typeof commitRecoverySnapshotExclusive;
    commitLegacyRecovery: typeof commitRecoverySnapshot;
    importLegacyRecoveryCandidate: typeof importLegacyRecoveryCandidate;
    migrationCandidateKey: string;
    candidateSession: ReturnType<typeof createRecoveryCandidateSession>;
    readRecoveryCandidate: typeof readRecoveryCandidate;
    migrationCandidateLock: string;
    seedMigrationFixture: () => string;
    recoveryLockName: string;
    recoverySession: ReturnType<typeof createRecoveryLeaseSession>;
    trackLeasedProduction: (token: string, key: string) => boolean;
    advanceLeasedProduction: typeof advanceProductionTransfer;
    handoffLeasedProduction: (token: string, key: string) => boolean;
    releaseLeasedRecipient: () => Promise<void>;
    mountLeasedAssignment: (damaged?: boolean, holdVerification?: boolean, strict?: boolean) => Promise<void>;
    finishLeasedVerification?: () => void;
    leaveLeasedAssignment: () => void;
    beginRecoveryLease: (unsupported?: boolean) => Promise<'acquired' | 'busy' | 'unsupported' | 'cancelled'>;
    cancelRecoveryLease: () => void;
    commitLeasedRecovery: RecoveryLease['commit'];
    releaseRecoveryLease: RecoveryLease['release'];
  }
}
// Isolated browser experiment only; the actual editor still uses its
// synchronous writer. The tests must not enable that writer concurrently.
window.commitExclusiveRecovery = commitRecoverySnapshotExclusive;
window.commitLegacyRecovery = commitRecoverySnapshot;
window.importLegacyRecoveryCandidate = importLegacyRecoveryCandidate;
window.migrationCandidateKey = STUDIO_RECOVERY_CANDIDATE_KEY;
window.candidateSession = createRecoveryCandidateSession();
window.readRecoveryCandidate = readRecoveryCandidate;
window.addEventListener('pagehide',()=>{void window.candidateSession.stop().catch(console.error);});
window.migrationCandidateLock = STUDIO_RECOVERY_CANDIDATE_LOCK;
window.recoveryLockName = STUDIO_RECOVERY_LOCK;
const recoverySession = createRecoveryLeaseSession();
window.recoverySession = recoverySession;
// Isolated receipt handoff probe; no real assignment or network operation.
window.trackLeasedProduction = (token, key) => {
  const commit = recoverySession.captureCommit();
  const raw = localStorage.getItem(STUDIO_RECOVERY_KEY);
  if (!commit || raw === null || !/^[a-f0-9]{64}$/.test(key)) return false;
  trackProductionTransfer(token, key, raw, commit);
  return true;
};
window.advanceLeasedProduction = advanceProductionTransfer;
let recipient: RecoveryLease | null = null;
window.handoffLeasedProduction = (token, key) => {
  const raw = localStorage.getItem(STUDIO_RECOVERY_KEY);
  if (recipient || raw === null || !/^[a-f0-9]{64}$/.test(key)) return false;
  const handle = recoverySession.handoff();
  if (!handle) return false;
  recipient = handle;
  try {
    trackProductionTransfer(token, key, raw, handle.commit);
    return true;
  } catch (error) {
    recipient = null;
    void handle.release().catch(console.error);
    throw error;
  }
};
window.releaseLeasedRecipient = async () => {
  const handle = recipient;
  recipient = null;
  await handle?.release();
};
window.addEventListener('pagehide', () => { void window.releaseLeasedRecipient().catch(console.error); });
// Only the isolated experiment: the editor's real lifecycle is unchanged.
window.addEventListener('pagehide', () => { void recoverySession.stop().catch(console.error); });
let lease: RecoveryLease | undefined;
let leaseController: AbortController | undefined;
window.beginRecoveryLease = async (unsupported = false) => {
  const controller = new AbortController();
  const result = await acquireRecoveryLease(unsupported ? null : undefined, controller.signal);
  if (result.status === 'acquired') {
    lease = result.lease;
    leaseController = controller;
  }
  return result.status;
};
window.cancelRecoveryLease = () => leaseController?.abort();
window.commitLeasedRecovery = (expected, replacement) => lease?.commit(expected, replacement) ?? { status: 'released' };
window.releaseRecoveryLease = async () => { await lease?.release(); };


// Deterministic mono PCM16, 8 kHz, 10 seconds. No uploaded or real speech.
function syntheticWav(offset = 0) {
  const data = new ArrayBuffer(44 + 160000), v = new DataView(data);
  for (const [offset, word] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']] as const)
    for (let i=0;i<4;i++) v.setUint8(offset+i,word.charCodeAt(i));
  v.setUint32(4,data.byteLength-8,true); v.setUint32(16,16,true);
  v.setUint16(20,1,true); v.setUint16(22,1,true); v.setUint32(24,8000,true);
  v.setUint32(28,16000,true); v.setUint16(32,2,true); v.setUint16(34,16,true);
  v.setUint32(40,160000,true);
  for(let i=0;i<80000;i++) v.setInt16(44+i*2,(i%200)-100+offset,true);
  return new File([data],'synthetic.wav',{type:'audio/wav'});
}
const originalSource=syntheticWav();
const alternateSource=syntheticWav(1);
const initial: StudioIntervention[] = [
  {id:'a',title:'Cliente',start:0,end:2,scriptPrompt:'',responseLimit:60,speakerRole:'doctor',language:'en'},
  {id:'b',title:'Hispanohablante',start:3,end:5,scriptPrompt:'',responseLimit:60,speakerRole:'patient',language:'es'},
];
const token='synthetic-transfer';
// Opt-in only for the synthetic benchmark. Never used by the real editor.
const exclusiveAutosave = new URLSearchParams(window.location.search).get('exclusive') === '1';
const autosaveSession = createRecoveryLeaseSession();
function leasedCommit(expected: string | null, replacement: string | null) {
  const result = autosaveSession.commit(expected, replacement);
  if (result.status === 'released') throw new Error('La reserva de respaldo ya no está activa.');
  return result;
}
let autosavePageEpoch = 0;
function releaseAutosave() {
  autosavePageEpoch++;
  void autosaveSession.stop().catch(console.error);
}
function Fixture() {
  const [source,setSource]=useState(originalSource);
  const [turns,setTurns]=useState(initial);
  const [confirmed,setConfirmed]=useState<ReadonlySet<string>>(new Set());
  const [report,setReport]=useState('');
  const [busy,setBusy]=useState(false);
  const [leasePending,setLeasePending]=useState(false);
  const [leaseNotice,setLeaseNotice]=useState('');
  const leaseRequest=useRef(false);
  const activeAudioFile=useRef<File|null>(source), editorRevision=useRef(0),editorialMetadataRevision=useRef(0),player=useRef<HTMLMediaElement|null>(null);
  const recovery=useStudioLocalRecovery({audio:source,duration:10,segments:turns,
    excludedTurns:[],confirmedIds:confirmed,workspaceTurnId:'a',activeProductionKeys:null,
    activeAudioFile,editorRevision,editorialMetadataRevision,player,disabled:busy,hasActiveEditorWork:false,
    ...(exclusiveAutosave ? {commitSnapshot:leasedCommit,afterPageHide:releaseAutosave} : {}),
    onRestore:saved=>{
      const restored=saved.segments.map((turn,index)=>({...turn,id:initial[index].id}));
      setTurns(restored);setConfirmed(new Set(restored.filter((_,index)=>saved.confirmed.has(index)).map(turn=>turn.id)));
    }});
  async function withLease(operation: () => boolean | undefined | Promise<boolean | undefined>) {
    if (!exclusiveAutosave) { await operation(); return; }
    if (leaseRequest.current) return;
    leaseRequest.current=true;
    const epoch=autosavePageEpoch;
    setLeasePending(true);setLeaseNotice('');
    try {
      const status=await autosaveSession.begin();
      if(epoch!==autosavePageEpoch) { await autosaveSession.stop(); return; }
      if(status!=='acquired') { setLeaseNotice('Reserva no disponible: '+status); return; }
      const keep=await operation();
      if(!keep||epoch!==autosavePageEpoch) await autosaveSession.stop();
    } catch(cause) {
      await autosaveSession.stop().catch(console.error);
      setLeaseNotice('No se pudo activar la reserva: '+String(cause));
    } finally { leaseRequest.current=false;setLeasePending(false); }
  }
  async function pause() {
    recovery.pauseRecovery();
    if(exclusiveAutosave) await autosaveSession.stop().catch(console.error);
  }
  async function clearProtected() {
    if (leaseRequest.current) return;
    if (recovery.recoveryEnabled) {
      if (recovery.clearRecovery()==='stopped') await autosaveSession.stop().catch(console.error);
    } else {
      await withLease(() => { recovery.clearRecovery(); return false; });
    }
  }
  async function changeSource() {
    if (leaseRequest.current || busy || recovery.recoveryVerifying) return;
    if (recovery.recoveryEnabled && !recovery.flushRecovery.current?.()) {
      setLeaseNotice('Cambio detenido: no se pudo guardar el proyecto.');
      return;
    }
    recovery.resetRecoveryForSource();
    const next=source===originalSource?alternateSource:originalSource;
    activeAudioFile.current=next;
    editorRevision.current++;
    setSource(next);setTurns(initial);setConfirmed(new Set());
    await autosaveSession.stop().catch(console.error);
    setLeaseNotice('Grabación cambiada; respaldo anterior conservado.');
  }
  async function prepare() {
    setBusy(true);setReport('');
    const controller=new AbortController();
    try {
      const parts=await planLocalWavParts(source,turns,controller.signal);
      if(parts.length!==1) throw new Error('Unexpected partition');
      const files=await prepareLocalWavAssignment(source,parts[0].turns,controller.signal);
      stageLocalWavHandoff(token,files);
      const incoming=peekLocalWavHandoff(token);
      if(!incoming) throw new Error('Missing transfer');
      const scenarios=await prepareRoleplayManifestImport(incoming,{localWav:true});
      const bytes=files.reduce((n,f)=>n+f.size,0);
      // Prove the manifest rejects a same-size modified clip.
      const altered=await incoming[1].arrayBuffer();
      new Uint8Array(altered)[44]^=1;
      let rejected=false;
      try {await prepareRoleplayManifestImport([incoming[0],new File([altered],incoming[1].name,{type:'audio/wav'}),...incoming.slice(2)],{localWav:true});}
      catch(cause){rejected=cause instanceof Error && /SHA-256/.test(cause.message);}
      clearStudioHandoff(token);
      setReport(JSON.stringify({titles:scenarios.map(s=>s.title),languages:scenarios.map(s=>s.studioLanguage),
        sizes:scenarios.map(s=>s.baseAudioFile.size),bytes,planned:parts[0].bytes,rejected,consumed:peekLocalWavHandoff(token)===null,
        hashes:scenarios.every(s=>/^[a-f0-9]{64}$/.test(s.sha256))}));
    } catch(cause) {setReport('Error: '+String(cause));}
    finally {clearStudioHandoff(token);setBusy(false);}
  }
  return <main className="space-y-3 p-3">
    <h1>Prueba aislada de recuperación</h1>
    <label>Título<input value={turns[0].title} onChange={e=>{editorRevision.current++;setTurns(prev=>prev.map((t,i)=>i===0?{...t,title:e.target.value}:t));}}/></label>
    <button onClick={()=>{editorialMetadataRevision.current++;setConfirmed(new Set(turns.map(t=>t.id)));}}>Confirmar cortes sintéticos</button>
    <p role="status" aria-label="Confirmaciones">{confirmed.size}/{turns.length}</p>
    <p role="status" aria-label="Respaldo">{recovery.recoveryStatus}</p>
    {exclusiveAutosave&&<p role="status" aria-label="Reserva experimental">{leaseNotice}</p>}
    {!recovery.recoveryEnabled&&!recovery.recoveryAvailable&&<button disabled={busy||leasePending||recovery.recoveryVerifying} onClick={()=>void withLease(()=>recovery.startRecovery(false))}>Activar respaldo</button>}
    {!recovery.recoveryEnabled&&recovery.recoveryAvailable&&<button disabled={busy||leasePending||recovery.recoveryVerifying} onClick={()=>void withLease(()=>recovery.startRecovery(true))}>Recuperar respaldo</button>}
    {recovery.recoveryEnabled&&<><button onClick={()=>void pause()}>Pausar respaldo</button><button onClick={()=>recovery.flushRecovery.current?.()}>Actualizar respaldo</button></>}
    {recovery.canResumeRecovery&&<button disabled={busy||leasePending||recovery.recoveryVerifying} onClick={()=>void withLease(recovery.resumeRecovery)}>Reanudar respaldo</button>}
    {exclusiveAutosave&&<>
      <button disabled={busy||leasePending||recovery.recoveryVerifying||(!recovery.recoveryAvailable&&!recovery.recoveryEnabled)} onClick={()=>void clearProtected()}>Eliminar respaldo experimental</button>
      <button disabled={busy||leasePending||recovery.recoveryVerifying} onClick={()=>void changeSource()}>Cambiar grabación sintética</button>
    </>}
    <button disabled={busy||confirmed.size!==turns.length} onClick={()=>void prepare()}>Preparar y verificar WAV</button>
    <output aria-label="Informe">{report}</output>
    <span hidden>{STUDIO_RECOVERY_KEY}</span>
  </main>;
}
window.seedMigrationFixture=()=>{
  const raw=createStudioRecovery(originalSource.size,'ab'.repeat(32),10,initial,new Set(),undefined,0);
  if(commitRecoverySnapshot(null,raw).status!=='saved') throw new Error('Existing legacy fixture');
  return raw;
};
const root=createRoot(document.getElementById('root')!);
root.render(<Fixture/>);
// Synthetic media and actual receiving component; no production API call.
window.mountLeasedAssignment=async(damaged=false,holdVerification=false,strict=false)=>{
  const assignmentToken='synthetic-owned-form';
  const hash='ab'.repeat(32), productionKey='d7'.repeat(32);
  const raw=createStudioRecovery(originalSource.size,hash,10,initial,new Set(),undefined,0);
  const parts=await planLocalWavParts(originalSource,initial,new AbortController().signal);
  const files=await prepareLocalWavAssignment(originalSource,parts[0].turns,new AbortController().signal);
  if(damaged){
    const bytes=await files[1].arrayBuffer();
    new Uint8Array(bytes)[44]^=1;
    files[1]=new File([bytes],files[1].name,{type:'audio/wav'});
  }
  if(await recoverySession.begin()!=='acquired') throw new Error('Cannot acquire fixture lock');
  let lease: RecoveryLease | null=null;
  try {
    if(recoverySession.commit(null,raw).status!=='saved') throw new Error('Unexpected existing fixture backup');
    stageLocalWavHandoff(assignmentToken,files);
    lease=recoverySession.handoff();
    if(!lease||!attachStudioRecoveryLease(assignmentToken,lease)) throw new Error('Cannot attach fixture lease');
    trackProductionTransfer(assignmentToken,productionKey,raw,lease.commit);
    if(holdVerification){
      // Pause only the first digest in the receiving form, not preparation.
      const originalDigest=crypto.subtle.digest;
      crypto.subtle.digest=async function(algorithm,data){
        crypto.subtle.digest=originalDigest;
        await new Promise<void>(resolve=>{window.finishLeasedVerification=resolve;});
        return originalDigest.call(this,algorithm,data);
      };
    }
    const assignment=<NewRoleplayForm studioTransfer={assignmentToken} preferGuidedStudioTransfer
      interpreters={[{id:101,name:'Intérprete de prueba',status:'Activo'}]} candidates={[]}/>;
    root.render(strict?<StrictMode>{assignment}</StrictMode>:assignment);
  } catch(error) {
    clearStudioHandoff(assignmentToken);
    await lease?.release();
    await recoverySession.stop();
    throw error;
  }
};
window.leaveLeasedAssignment=()=>root.render(<Fixture/>);
