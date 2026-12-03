// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import * as timeFormat from '@/lib/roleplay-studio/format-time';
import { useStudioCardActions } from './useStudioCardActions';
import StudioInterventionCard, { type StudioIntervention } from './StudioInterventionCard';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const segment: StudioIntervention = {
  id:'turn-a',title:'Consulta',start:1,end:4,scriptPrompt:'Interpreta',responseLimit:60,
  speakerRole:'doctor',language:'en',
};
function makeProps(overrides: Partial<ComponentProps<typeof StudioInterventionCard>> = {}): ComponentProps<typeof StudioInterventionCard> {
  return {
    segment,index:2,canPreviewPair:false,caption:'Referencia privada',compactRows:false,focusMode:true,
    expandedSegmentId:segment.id,advancedTurnId:null,turnActionFeedback:null,boundaryProposal:null,
    canUseBoundaryProposal:false,proposalPreviewId:'boundary-proposal:turn-a',previewingId:null,pairPreviewId:null,duration:90,
    seekAudio:vi.fn(),splitAtPlayhead:vi.fn(),mergeWithNext:vi.fn(),separateCompound:vi.fn(),
    previewPairWithoutGap:vi.fn(),previewSegment:vi.fn(),removeIntervention:vi.fn(),update:vi.fn(),
    insertProtocol:vi.fn(),markAtPlayhead:vi.fn(),applyBoundaryProposal:vi.fn(),onToggleExpanded:vi.fn(),onToggleAdvanced:vi.fn(),
    ...overrides,
  };
}
function setup(overrides: Partial<ComponentProps<typeof StudioInterventionCard>> = {}) {
  const props = makeProps(overrides);
  return {props,...render(<StudioInterventionCard {...props}/>)};
}
describe('controlled intervention editor',()=>{
  it('keeps the focus form concise and delegates classification and advanced fields by stable ID',()=>{
    const {props,rerender}=setup();
    expect(screen.getByRole('article').id).toBe('studio-intervention-turn-a');
    expect(screen.getByText('Referencia privada')).toBeTruthy();
    const advanced=screen.getByRole('button',{name:'Ajustes avanzados'});
    expect(advanced.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByLabelText('Título').closest('#studio-advanced-turn-a')?.hasAttribute('hidden')).toBe(true);
    fireEvent.click(screen.getByRole('button',{name:'Hispanohablante · ES'}));
    expect(vi.mocked(props.update).mock.calls).toEqual([['turn-a',{speakerRole:'patient',language:'es'}]]);
    fireEvent.click(advanced);
    expect(props.onToggleAdvanced).toHaveBeenCalledExactlyOnceWith('turn-a');
    rerender(<StudioInterventionCard {...props} advancedTurnId="turn-a"/>);
    fireEvent.change(screen.getByLabelText('Título'),{target:{value:'Consulta revisada'}});
    fireEvent.change(screen.getByLabelText('Inicio (segundos)'),{target:{value:'2'}});
    expect(props.update).toHaveBeenCalledWith('turn-a',{title:'Consulta revisada'});
    expect(props.update).toHaveBeenCalledWith('turn-a',{start:2});
    expect(props.previewSegment).not.toHaveBeenCalled();
  });
  it('groups advanced metadata responsively without duplicating fields or changing their actions',()=>{
    const {props,rerender}=setup({advancedTurnId:segment.id});
    const fields=screen.getByRole('group',{name:'Datos de la intervención'});
    const title=screen.getByLabelText('Título');
    const response=screen.getByLabelText('Límite de respuesta (segundos)');
    expect(fields.contains(title)).toBe(true);
    expect(fields.contains(response)).toBe(true);
    expect(fields.className).toContain('sm:grid-cols-');
    fireEvent.change(title,{target:{value:'Consulta actualizada'}});
    fireEvent.change(response,{target:{value:'45'}});
    expect(vi.mocked(props.update).mock.calls).toEqual([
      ['turn-a',{title:'Consulta actualizada'}],['turn-a',{responseLimit:45}],
    ]);
    expect(props.previewSegment).not.toHaveBeenCalled();
    rerender(<StudioInterventionCard {...props} focusMode={false}/>);
    expect(screen.getAllByLabelText('Título')).toHaveLength(1);
    expect(screen.getAllByLabelText('Límite de respuesta (segundos)')).toHaveLength(1);
    expect(screen.getAllByLabelText('Inicio (segundos)')).toHaveLength(1);
    expect(screen.getAllByLabelText('Final (segundos)')).toHaveLength(1);
  });
  it('nudges only the requested boundary by 100 ms and preserves the explicit playback workflow',()=>{
    const {props,rerender}=setup({segment:{...segment,start:1.025,end:3.975}});
    const button=(name:string)=>screen.getByRole('button',{name});
    fireEvent.click(button('Inicio: retroceder 100 milisegundos'));
    fireEvent.click(button('Inicio: avanzar 100 milisegundos'));
    fireEvent.click(button('Final: retroceder 100 milisegundos'));
    fireEvent.click(button('Final: avanzar 100 milisegundos'));
    expect(vi.mocked(props.update).mock.calls).toEqual([
      ['turn-a',{start:0.925}],['turn-a',{start:1.125}],
      ['turn-a',{end:3.875}],['turn-a',{end:4.075}],
    ]);
    expect(props.previewSegment).not.toHaveBeenCalled();
    rerender(<StudioInterventionCard {...props} segment={{...segment,start:0,end:0.15}} duration={0.2}/>);
    for(const name of ['Inicio: retroceder 100 milisegundos','Inicio: avanzar 100 milisegundos','Final: retroceder 100 milisegundos','Final: avanzar 100 milisegundos']){
      expect(button(name)).toHaveProperty('disabled',true);
      fireEvent.click(button(name));
    }
    rerender(<StudioInterventionCard {...props} segment={{...segment,end:12,ranges:[{start:1,end:4},{start:9,end:12}]}}/>);
    expect(button('Inicio: avanzar 100 milisegundos')).toHaveProperty('disabled',true);
    expect(button('Final: retroceder 100 milisegundos')).toHaveProperty('disabled',true);
    expect(props.update).toHaveBeenCalledTimes(4);
  });
  it('limits edge auditions to the selected interval and disables invalid and compound cuts',()=>{
    const {props,rerender}=setup({segment:{...segment,start:1,end:1.5}});
    fireEvent.click(screen.getByRole('button',{name:'Escuchar inicio'}));
    fireEvent.click(screen.getByRole('button',{name:'Escuchar final'}));
    for(const [clip] of vi.mocked(props.previewSegment).mock.calls){
      expect(clip.start).toBe(1);
      expect(clip.end).toBe(1.5);
    }
    expect(props.previewSegment).toHaveBeenCalledTimes(2);
    rerender(<StudioInterventionCard {...props} segment={{...segment,start:4,end:4}}/>);
    expect(screen.getByRole('button',{name:'Escuchar inicio'})).toHaveProperty('disabled',true);
    rerender(<StudioInterventionCard {...props} segment={{...segment,end:12,ranges:[{start:1,end:4},{start:9,end:12}]}}/>);
    expect(screen.getByRole('button',{name:'Escuchar final'})).toHaveProperty('disabled',true);
    expect(props.update).not.toHaveBeenCalled();
  });
  it('shows selected audio duration and invalid bounds independently of speaker review',()=>{
    const {props,rerender}=setup({segment:{...segment,start:1.025,end:3.975,speakerRole:'unknown',language:'unknown'}});
    const status=()=>screen.getByRole('status',{name:'Duración del corte'});
    expect(status().textContent).toContain('Audio útil: 2.950 s');
    rerender(<StudioInterventionCard {...props} segment={{...segment,start:4,end:4}}/>);
    expect(status().textContent).toContain('Límites no válidos');
    rerender(<StudioInterventionCard {...props} segment={{...segment,start:1,end:301.1}} duration={400}/>);
    expect(status().textContent).toContain('Límites no válidos');
    rerender(<StudioInterventionCard {...props} segment={{...segment,end:12,ranges:[{start:1,end:4},{start:9,end:12}]}}/>);
    expect(status().textContent).toContain('Audio útil: 6.000 s');
    expect(props.update).not.toHaveBeenCalled();
    expect(props.previewSegment).not.toHaveBeenCalled();
  });
  it('keeps precise boundary fields visible in focus mode without duplicating them',()=>{
    const {props,rerender}=setup();
    const start=screen.getByLabelText('Inicio (segundos)');
    const end=screen.getByLabelText('Final (segundos)');
    expect(start.closest('[hidden]')).toBeNull();
    expect(end.closest('[hidden]')).toBeNull();
    expect(start.getAttribute('step')).toBe('0.001');
    expect(end.getAttribute('step')).toBe('0.001');
    fireEvent.change(start,{target:{value:'1.025'}});
    fireEvent.change(end,{target:{value:'3.975'}});
    expect(vi.mocked(props.update).mock.calls).toEqual([['turn-a',{start:1.025}],['turn-a',{end:3.975}]]);
    expect(props.previewSegment).not.toHaveBeenCalled();
    expect(props.onToggleAdvanced).not.toHaveBeenCalled();
    rerender(<StudioInterventionCard {...props} advancedTurnId="turn-a"/>);
    expect(screen.getAllByLabelText('Inicio (segundos)')).toHaveLength(1);
    expect(screen.getAllByLabelText('Final (segundos)')).toHaveLength(1);
    expect(screen.getByLabelText('Inicio (segundos)')).toBe(start);
    rerender(<StudioInterventionCard {...props} focusMode={false}/>);
    expect(screen.getAllByLabelText('Inicio (segundos)')).toHaveLength(1);
    expect(screen.getAllByLabelText('Final (segundos)')).toHaveLength(1);
  });
  it('delegates quick boundary marks by stable ID and disables them for compound cuts',()=>{
    const {props,rerender}=setup();
    fireEvent.click(screen.getByRole('button',{name:'Marcar inicio actual'}));
    fireEvent.click(screen.getByRole('button',{name:'Marcar fin actual'}));
    expect(vi.mocked(props.markAtPlayhead).mock.calls).toEqual([['turn-a','start'],['turn-a','end']]);
    expect(props.previewSegment).not.toHaveBeenCalled();
    expect(props.onToggleAdvanced).not.toHaveBeenCalled();
    rerender(<StudioInterventionCard {...props} segment={{...segment,end:12,ranges:[{start:1,end:4},{start:9,end:12}]}}/>);
    const start=screen.getByRole('button',{name:'Marcar inicio actual'});
    const end=screen.getByRole('button',{name:'Marcar fin actual'});
    expect(start).toHaveProperty('disabled',true);
    expect(end).toHaveProperty('disabled',true);
    fireEvent.click(start);
    fireEvent.click(end);
    expect(props.markAtPlayhead).toHaveBeenCalledTimes(2);
  });
  it('expands long private references without changing their text, audio or editorial state',()=>{
    const caption='Referencia privada extensa. '.repeat(20).trim();
    const {props,rerender}=setup({caption});
    const reference=screen.getByText(caption);
    const toggle=screen.getByRole('button',{name:'Ver transcripción completa'});
    expect(toggle.getAttribute('aria-controls')).toBe(reference.id);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(reference.className).toContain('line-clamp-3');
    fireEvent.click(toggle);
    expect(screen.getByRole('button',{name:'Reducir transcripción'}).getAttribute('aria-expanded')).toBe('true');
    expect(reference.className).not.toContain('line-clamp-3');
    expect(reference.textContent).toBe(caption);
    fireEvent.click(screen.getByRole('button',{name:'Reducir transcripción'}));
    expect(reference.className).toContain('line-clamp-3');
    expect(screen.getAllByText(caption)).toHaveLength(1);
    expect(props.update).not.toHaveBeenCalled();
    expect(props.previewSegment).not.toHaveBeenCalled();
    rerender(<StudioInterventionCard {...props} focusMode={false}/>);
    expect(screen.queryByRole('button',{name:'Ver transcripción completa'})).toBeNull();
    expect(screen.getByText(caption).className).not.toContain('line-clamp-3');
  });
  it('keeps short references readable and compacts multiline references in focus mode',()=>{
    const {props,rerender}=setup();
    expect(screen.queryByRole('button',{name:'Ver transcripción completa'})).toBeNull();
    expect(screen.getByText('Referencia privada').className).not.toContain('line-clamp-3');
    const multiline='Uno\nDos\nTres\nCuatro';
    rerender(<StudioInterventionCard {...props} caption={multiline}/>);
    expect(screen.getByRole('button',{name:'Ver transcripción completa'})).toBeTruthy();
    expect(screen.getByText('Uno Dos Tres Cuatro').className).toContain('line-clamp-3');
  });
  it('keeps focused profile controls before the private reference without duplicating them',()=>{
    setup({caption:'Referencia privada extensa '.repeat(80)});
    const profile=screen.getByRole('group',{name:'Perfil de intervención 3'});
    const reference=screen.getByText(/Referencia privada extensa/);
    expect(profile.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(profile.querySelectorAll('button')).toHaveLength(3);
    expect(screen.getAllByRole('group',{name:'Perfil de intervención 3'})).toHaveLength(1);
  });
  it('offers exactly three profiles in compact view without guessing interpreter language',()=>{
    const {props}=setup({compactRows:true,expandedSegmentId:null,segment:{...segment,speakerRole:'unknown',language:'unknown'}});
    expect(screen.getByRole('group',{name:'Perfil de intervención 3'}).querySelectorAll('button')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button',{name:'Intérprete original — excluir'}));
    expect(props.update).toHaveBeenCalledExactlyOnceWith('turn-a',{speakerRole:'interpreter',language:'unknown'});
  });
  it('keeps a Spanish interpreter profile active and changes language independently',()=>{
    const {props}=setup({segment:{...segment,speakerRole:'interpreter',language:'es'}});
    expect(screen.getByRole('button',{name:'Intérprete original — excluir'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button',{name:'Español',exact:true}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Perfil o idioma pendiente de revisar')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Intérprete original — excluir'}));
    expect(props.update).toHaveBeenCalledWith('turn-a',{speakerRole:'interpreter',language:'es'});
    fireEvent.click(screen.getByRole('button',{name:'Inglés',exact:true}));
    expect(props.update).toHaveBeenCalledWith('turn-a',{language:'en'});
  });
  it('keeps compact profile choices and grouped cutting tools directly available',()=>{
    const {props}=setup({compactRows:true,focusMode:false,expandedSegmentId:null,
      segment:{...segment,title:'Consulta de seguimiento con un título muy largo para pantallas pequeñas'}});
    const profiles=screen.getByRole('group',{name:'Perfil de intervención 3'});
    expect(profiles.querySelectorAll('button')).toHaveLength(3);
    expect(profiles.className).toContain('grid-cols-2');
    expect(screen.getByRole('button',{name:'Intérprete original — excluir'}).className).toContain('col-span-2');
    const tools=screen.getByRole('group',{name:'Herramientas de intervención 3'});
    for (const button of tools.querySelectorAll('button')) expect(button.className).toContain('min-h-11');
    expect(screen.getByRole('heading',{level:3}).className).not.toContain('truncate');
    fireEvent.click(screen.getByRole('button',{name:'Escuchar fragmento de intervención 3'}));
    expect(props.previewSegment).toHaveBeenCalledExactlyOnceWith(props.segment);
    fireEvent.click(screen.getByRole('button',{name:'Editar'}));
    expect(props.onToggleExpanded).toHaveBeenCalledExactlyOnceWith('turn-a');
    expect(props.update).not.toHaveBeenCalled();
  });
  it('prioritizes compact classification over cutting tools and avoids duplicate private captions when expanded',()=>{
    const {props,rerender}=setup({compactRows:true,focusMode:false,expandedSegmentId:null});
    const profile=screen.getByRole('group',{name:'Perfil de intervención 3'});
    const tools=screen.getByRole('group',{name:'Herramientas de intervención 3'});
    expect(profile.compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('Referencia privada')).toHaveLength(1);
    rerender(<StudioInterventionCard {...props} expandedSegmentId={segment.id}/>);
    expect(screen.getAllByRole('group',{name:'Perfil de intervención 3'})).toHaveLength(1);
    expect(screen.getAllByRole('group',{name:'Herramientas de intervención 3'})).toHaveLength(1);
    expect(screen.getAllByText('Referencia privada')).toHaveLength(1);
    expect(screen.getByText('Transcripción de referencia · solo editor')).toBeTruthy();
    expect(screen.getByLabelText('Título')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Contraer'}).getAttribute('aria-expanded')).toBe('true');
  });
  it('uses shared theme tokens for compact action boundaries and preserves selected profile state',()=>{
    setup({compactRows:true,focusMode:false,expandedSegmentId:null});
    const tools=screen.getByRole('group',{name:'Herramientas de intervención 3'});
    for (const button of tools.querySelectorAll('button')) {
      expect(button.className).toContain('border-[var(--theme-control-border)]');
    }
    const client=screen.getByRole('button',{name:'Cliente · EN'});
    expect(client.getAttribute('aria-pressed')).toBe('true');
    expect(client.className).toContain('theme-action-primary');
    const spanish=screen.getByRole('button',{name:'Hispanohablante · ES'});
    expect(spanish.getAttribute('aria-pressed')).toBe('false');
    expect(spanish.className).toContain('theme-action-secondary');
  });
  it('does not let compound cuts be edited as continuous ranges',()=>{
    const compound={...segment,end:12,ranges:[{start:1,end:4},{start:9,end:12}]};
    const {props}=setup({segment:compound,advancedTurnId:segment.id});
    expect(screen.getByLabelText('Inicio (segundos)')).toHaveProperty('disabled',true);
    expect(screen.getByLabelText('Final (segundos)')).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:/Dividir intervención 3/})).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:/Unir intervención 3/})).toHaveProperty('disabled',true);
    fireEvent.click(screen.getByRole('button',{name:'Separar cortes de intervención 3'}));
    expect(props.separateCompound).toHaveBeenCalledWith('turn-a');
  });
  it('skips unchanged card work while dispatching actions from the latest committed parent render',()=>{
    const props = makeProps();
    const initial = vi.fn();
    const next = vi.fn();
    const format = vi.spyOn(timeFormat, 'formatStudioTime');
    function Parent({tick, update}: {tick: number; update: typeof props.update}) {
      const actions = useStudioCardActions({...props, update});
      return <><span>Cursor {tick}</span><StudioInterventionCard {...props} {...actions}/></>;
    }
    const {rerender} = render(<Parent tick={1} update={initial}/>);
    expect(format).toHaveBeenCalled();
    format.mockClear();
    rerender(<Parent tick={2} update={next}/>);
    expect(screen.getByText('Cursor 2')).toBeTruthy();
    expect(format).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Hispanohablante · ES'}));
    expect(next).toHaveBeenCalledWith('turn-a',{speakerRole:'patient',language:'es'});
    expect(initial).not.toHaveBeenCalled();
  });
  it('previews a boundary proposal without applying it',()=>{
    const {props}=setup({boundaryProposal:{start:1.2,end:3.8,reason:'silence'},canUseBoundaryProposal:true});
    fireEvent.click(screen.getByRole('button',{name:'Escuchar propuesta'}));
    expect(props.previewSegment).toHaveBeenCalledWith({...segment,id:'boundary-proposal:turn-a',start:1.2,end:3.8});
    expect(props.applyBoundaryProposal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Aplicar ajuste de tiempos'}));
    expect(props.applyBoundaryProposal).toHaveBeenCalledOnce();
  });
});
