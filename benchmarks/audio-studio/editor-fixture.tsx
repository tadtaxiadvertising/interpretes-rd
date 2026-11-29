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
root.render(<RoleplayStudioPage/>);
// Substitute only the Next.js navigation/server-provided props. Keep the
// in-memory handoff and the actual assignment form import logic intact.
window.mountEditorAssignment=(token,keyed=false,receipt=keyed)=>{
  root.render(<NewRoleplayForm studioTransfer={token} creationRecoveryEnabled={keyed} receiptRecoveryEnabled={receipt}
    interpreters={[{id:101,name:'Intérprete de prueba',status:'Activo'}]}
    candidates={[]}/>);
};
