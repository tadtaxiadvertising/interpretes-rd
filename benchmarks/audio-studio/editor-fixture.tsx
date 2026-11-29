import { createRoot } from 'react-dom/client';
import '@/app/globals.css';
import RoleplayStudioPage from '@/app/admin/roleplays/studio/page';
import { peekLocalWavHandoff } from '@/lib/roleplay-studio/assignment-handoff';
import { prepareRoleplayManifestImport } from '@/lib/roleplay-manifest-import';

declare global {
  interface Window {
    inspectEditorTransfer: (token:string)=>Promise<{count:number;languages:(string|undefined)[];sizes:number[];privateTextInManifest:boolean}|null>;
  }
}
// Read the actual staged package, without opening the assignment form or
// creating a session. Do not bypass the editor's explicit transfer handler.
window.inspectEditorTransfer=async token=>{
  const files=peekLocalWavHandoff(token);
  if(!files)return null;
  const scenarios=await prepareRoleplayManifestImport(files,{localWav:true});
  return {count:scenarios.length,languages:scenarios.map(s=>s.studioLanguage),
    sizes:scenarios.map(s=>s.baseAudioFile.size),
    privateTextInManifest:(await files[0].text()).includes('PRIVATE_FIXTURE')};
};
createRoot(document.getElementById('root')!).render(<RoleplayStudioPage/>);
