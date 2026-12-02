// @vitest-environment jsdom
import { describe,it,expect,vi,afterEach } from 'vitest';
import { render,screen,fireEvent,cleanup } from '@testing-library/react';
import { StudioGuidedNavigation,stageForStudioAnchor } from './StudioGuidedNavigation';
const steps=[{stage:'source',title:'1. Grabación',detail:'Lista',available:true,done:true},{stage:'transcript',title:'2. Transcripción',detail:'Opcional',available:true,done:false},{stage:'edit',title:'3. Intervenciones',detail:'Revisar',available:true,done:false},{stage:'finish',title:'4. Exportación',detail:'Pendiente',available:false,done:false}] as const;
describe('guided studio navigation',()=>{
 afterEach(cleanup);
 it('maps existing anchors to stable stages',()=>{
   expect(stageForStudioAnchor('#studio-subtitles')).toBe('transcript');
   expect(stageForStudioAnchor('#studio-transcript-review')).toBe('transcript');
   expect(stageForStudioAnchor('#studio-happyscribe')).toBe('source');
   expect(stageForStudioAnchor('#studio-export')).toBe('finish');
   expect(stageForStudioAnchor('#unrelated')).toBeNull();
 });
 it('shows current stage and prevents unavailable transitions',()=>{
   const change=vi.fn();
   render(<StudioGuidedNavigation steps={[...steps]} active="edit" recommended="transcript" disabled={false} onChange={change}/>);
   expect(screen.getByRole('button',{name:/3. Intervenciones/}).getAttribute('aria-current')).toBe('step');
   expect(screen.getByRole('button',{name:/Siguiente: Exportación/})).toHaveProperty('disabled',true);
   fireEvent.click(screen.getByRole('button',{name:'Anterior'}));
   expect(change).toHaveBeenCalledWith('transcript');
 });
 it('disables navigation while a protected operation is active',()=>{
   render(<StudioGuidedNavigation steps={[...steps]} active="source" recommended="source" disabled onChange={vi.fn()}/>);
   expect(screen.getByRole('button',{name:/Siguiente: Transcripción/})).toHaveProperty('disabled',true);
 });
});
