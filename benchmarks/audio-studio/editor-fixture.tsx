import { createRoot } from 'react-dom/client';
import '@/app/globals.css';
import RoleplayStudioPage from '@/app/admin/roleplays/studio/page';
import NewRoleplayForm from '@/app/admin/roleplays/new/NewRoleplayForm';
import { peekLocalWavHandoff } from '@/lib/roleplay-studio/assignment-handoff';
import { prepareRoleplayManifestImport } from '@/lib/roleplay-manifest-import';

declare global {
  interface Window {
    mountEditorAssignment: (token:string,keyed?:boolean,receipt?:boolean)=>void;
    inspectEditorTransfer: (token:string)=>Promise<{count:number;languages:(string|undefined)[];sizes:number[];privateTextInManifest:boolean}|null>;
  }
}
// Read the actual staged package before mounting the assignment form.
// Do not bypass the editor's explicit transfer handler.
window.inspectEditorTransfer=async token=>{
  const files=peekLocalWavHandoff(token);
  if(!files)return null;
  const scenarios=await prepareRoleplayManifestImport(files,{localWav:true});
  return {count:scenarios.length,languages:scenarios.map(s=>s.studioLanguage),
    sizes:scenarios.map(s=>s.baseAudioFile.size),
    privateTextInManifest:(await files[0].text()).includes('PRIVATE_FIXTURE')};
};
const root=createRoot(document.getElementById('root')!);
// Optional geometry fixture reproduces the scroll viewport and fixed mobile
// menu of DashboardShell without importing its auth/presence actions.
const mobileShell=new URLSearchParams(window.location.search).get('shell')==='mobile';
root.render(mobileShell ? <div style={{height:'100dvh',display:'flex',flexDirection:'column',overflow:'hidden'}}>
  <header style={{height:64,flexShrink:0}} aria-label="Cabecera sintética"/>
  <main data-testid="studio-shell-scroll" style={{flex:'1 1 0%',minHeight:0,overflowY:'auto',padding:16}}>
    <div style={{paddingBottom:'calc(6rem + env(safe-area-inset-bottom))'}}><RoleplayStudioPage/></div>
  </main>
  <nav data-mobile-bottom-nav aria-label="Menú móvil sintético" style={{position:'fixed',bottom:0,left:0,right:0,height:'calc(4rem + env(safe-area-inset-bottom))',zIndex:50,background:'var(--theme-nav)'}}/>
</div> : <RoleplayStudioPage/>);
// Substitute only the Next.js navigation/server-provided props. Keep the
// in-memory handoff and the actual assignment form import logic intact.
window.mountEditorAssignment=(token,keyed=false,receipt=keyed)=>{
  root.render(<NewRoleplayForm studioTransfer={token} preferGuidedStudioTransfer creationRecoveryEnabled={keyed} receiptRecoveryEnabled={receipt}
    interpreters={[{id:101,name:'Intérprete de prueba',status:'Activo'}]}
    candidates={[]}/>);
};
