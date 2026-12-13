// @vitest-environment jsdom
import { describe,it,expect,vi,afterEach } from 'vitest';
import { render,screen,fireEvent,cleanup } from '@testing-library/react';
import { StudioGuidedNavigation,stageForStudioAnchor } from './StudioGuidedNavigation';
const steps=[{stage:'source',title:'1. Grabación',detail:'Lista',available:true,done:true},{stage:'transcript',title:'2. Transcripción',detail:'Importa o continúa manualmente',available:true,done:false,optional:true},{stage:'edit',title:'3. Intervenciones',detail:'Revisar',available:true,done:false},{stage:'finish',title:'4. Exportación',detail:'Pendiente',available:false,done:false}] as const;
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
 it('counts only essential stages without claiming optional transcription was completed',()=>{
   render(<StudioGuidedNavigation steps={[...steps]} active="edit" recommended="edit" disabled={false} onChange={vi.fn()}/>);
   expect(screen.getByText('1/3 etapas esenciales listas')).toBeTruthy();
   expect(screen.getByText('Opcional',{exact:true})).toBeTruthy();
   expect(screen.getByRole('progressbar',{name:'Etapa actual'}).getAttribute('aria-valuenow')).toBe('3');
 });
 it('explains why navigation is locked in the header and compact dock',()=>{
   const change=vi.fn();
   const reason='Importación en curso. Espera a que termine para cambiar de etapa.';
   const {rerender}=render(<StudioGuidedNavigation steps={[...steps]} active="transcript" recommended="edit" disabled blockedReason={reason} onChange={change}/>);
   expect(screen.getByRole('status').textContent).toBe(reason);
   fireEvent.click(screen.getByRole('button',{name:'Anterior'}));
   fireEvent.click(screen.getByRole('button',{name:/Siguiente: Intervenciones/}));
   expect(change).not.toHaveBeenCalled();
   rerender(<StudioGuidedNavigation steps={[...steps]} active="transcript" recommended="edit" disabled blockedReason={reason} onChange={change} compact/>);
   expect(screen.getByText(reason)).toBeTruthy();
   expect(screen.getByRole('button',{name:'Anterior'})).toHaveProperty('disabled',true);
   expect(screen.getByRole('button',{name:/Siguiente: Intervenciones/})).toHaveProperty('disabled',true);
 });
 it('disables navigation while a protected operation is active',()=>{
   render(<StudioGuidedNavigation steps={[...steps]} active="source" recommended="source" disabled onChange={vi.fn()}/>);
   expect(screen.getByRole('button',{name:/Siguiente: Transcripción/})).toHaveProperty('disabled',true);
 });
});
