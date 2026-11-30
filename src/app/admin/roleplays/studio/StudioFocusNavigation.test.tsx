// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import StudioFocusNavigation from './StudioFocusNavigation';

afterEach(cleanup);

const turns = [
  {segment:{id:'a',title:'Primera'},index:0},
  {segment:{id:'c',title:'Tercera',sourceSpeakerGroup:'speaker 1'},index:2},
  {segment:{id:'e',title:'Quinta'},index:4},
];
function setup(overrides: Partial<ComponentProps<typeof StudioFocusNavigation>> = {}) {
  const props: ComponentProps<typeof StudioFocusNavigation> = {
    visibleSegments:turns,focusedTurn:turns[1],focusIndex:1,totalTurns:5,workspaceActive:true,
    canConfirmFocused:true,editingDisabled:false,confirmed:false,focusedReviewIssue:null,
    sourceProfileCount:2,sourceGroupSelected:false,onToggleSourceGroup:vi.fn(),previewActive:false,playhead:10,duration:90,
    onFocusCard:vi.fn(),listenAfterConfirm:false,onListenAfterConfirmChange:vi.fn(),
    onSelect:vi.fn(),onConfirm:vi.fn(),onExclude:vi.fn(),onApplyProfile:vi.fn(),
    onPreview:vi.fn(),onPause:vi.fn(),onSkip:vi.fn(),onSeek:vi.fn(),...overrides,
  };
  return {props,...render(<StudioFocusNavigation {...props}/>)};
}

describe('focused intervention navigation',()=>{
  it('renders one set of controls and keeps secondary help collapsed by default',()=>{
    setup();
    expect(screen.getAllByRole('group',{name:'Reproducción en modo enfoque'})).toHaveLength(1);
    expect(screen.getAllByRole('button',{name:'Escuchar intervención activa'})).toHaveLength(1);
    expect(screen.getAllByRole('button',{name:'Confirmar y avanzar'})).toHaveLength(1);
    expect(screen.getAllByRole('button',{name:'Excluir y avanzar'})).toHaveLength(1);
    expect(screen.getAllByRole('slider')).toHaveLength(1);
    const summary=screen.getByText('Ayuda de reproducción y teclado');
    const details=summary.closest('details')!;
    expect(details.open).toBe(false);
    expect(details.querySelector('#studio-focused-shortcuts')).toBeTruthy();
    expect(details.querySelector('#studio-next-preview-help')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Usar atajos de teclado'})).toBeTruthy();
    expect(screen.getByRole('checkbox',{name:'Escuchar siguiente al confirmar'})).toBeTruthy();
  });
  it('keeps progress and selection in a single compact group with accessible navigation',()=>{
    const {props}=setup();
    const group=within(screen.getByRole('group',{name:'Selección de intervención'}));
    expect(group.getByRole('status').textContent).toBe('Intervención 3 de 5 · 2 de 3 visibles');
    expect(group.getByLabelText('Ir a intervención')).toHaveProperty('value','c');
    expect(group.getAllByRole('combobox')).toHaveLength(1);
    fireEvent.click(group.getByRole('button',{name:'Anterior intervención'}));
    fireEvent.click(group.getByRole('button',{name:'Siguiente intervención'}));
    expect(vi.mocked(props.onSelect).mock.calls).toEqual([['a'],['e']]);
    expect(props.onPreview).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  it('places playback and confirmation before secondary keyboard assistance',()=>{
    const {props}=setup();
    const playback=screen.getByRole('button',{name:'Escuchar intervención activa'});
    const confirm=screen.getByRole('button',{name:'Confirmar y avanzar'});
    const keyboard=screen.getByRole('button',{name:'Usar atajos de teclado'});
    expect(playback.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(confirm.compareDocumentPosition(keyboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(keyboard);
    expect(props.onFocusCard).toHaveBeenCalledOnce();
    expect(props.onPreview).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  it('groups secondary controls and preserves voice protection warnings before applying profiles',()=>{
    const {props,rerender}=setup({sourceProfilePreview:{hidden:2,protected:1,incompatible:3}});
    const options=within(screen.getByRole('group',{name:'Opciones de reproducción y teclado'}));
    expect(options.getByRole('checkbox',{name:'Escuchar siguiente al confirmar'})).toBeTruthy();
    expect(options.getByRole('button',{name:'Usar atajos de teclado'})).toBeTruthy();
    expect(options.getByText('Ayuda de reproducción y teclado').closest('details')?.open).toBe(false);
    const voice=within(screen.getByRole('group',{name:'Herramientas de grupo de voz'}));
    const warning=voice.getByText('No se modificarán: 2 ocultas por filtros · 1 confirmadas · 3 con perfil o idioma distinto.');
    const apply=voice.getByRole('button',{name:/Aplicar perfil a 2 turnos/});
    expect(warning.compareDocumentPosition(apply) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(voice.getByRole('button',{name:'Revisar este grupo de voz'}));
    expect(props.onToggleSourceGroup).toHaveBeenCalledOnce();
    expect(props.onApplyProfile).not.toHaveBeenCalled();
    expect(props.onPreview).not.toHaveBeenCalled();
    rerender(<StudioFocusNavigation {...props} focusedTurn={turns[0]} focusIndex={0}
      sourceProfileCount={0} sourceProfilePreview={undefined}/>);
    expect(screen.queryByRole('group',{name:'Herramientas de grupo de voz'})).toBeNull();
    expect(screen.getByRole('group',{name:'Opciones de reproducción y teclado'})).toBeTruthy();
  });
  it('delegates opt-in without starting playback or confirming a turn',()=>{
    const {props,rerender}=setup();
    const optIn=screen.getByRole('checkbox',{name:'Escuchar siguiente al confirmar'});
    expect(optIn).toHaveProperty('checked',false);
    fireEvent.click(optIn);
    expect(props.onListenAfterConfirmChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.onPreview).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    rerender(<StudioFocusNavigation {...props} listenAfterConfirm editingDisabled/>);
    expect(optIn).toHaveProperty('checked',true);
    expect(optIn).toHaveProperty('disabled',true);
  });
  it('uses visible neighbors and preserves original numbering without starting playback',()=>{
    const {props}=setup();
    expect(screen.getByText('Intervención 3 de 5 · 2 de 3 visibles')).toBeTruthy();
    const select=screen.getByLabelText('Ir a intervención') as HTMLSelectElement;
    expect(Array.from(select.options).map(o=>o.textContent)).toEqual(['#1 · Primera','#3 · Tercera','#5 · Quinta']);
    fireEvent.click(screen.getByRole('button',{name:'Anterior intervención'}));
    fireEvent.click(screen.getByRole('button',{name:'Siguiente intervención'}));
    fireEvent.change(select,{target:{value:'e'}});
    expect(vi.mocked(props.onSelect).mock.calls).toEqual([['a'],['e'],['e']]);
    expect(props.onPreview).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  it('preserves boundary and review guards while allowing playback',()=>{
    const {props}=setup({focusedTurn:turns[0],focusIndex:0,editingDisabled:true,canConfirmFocused:false,focusedReviewIssue:'Revisa los tiempos'});
    expect(screen.getByRole('button',{name:'Anterior intervención'})).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:'Confirmar y avanzar'})).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:'Excluir y avanzar'})).toHaveProperty('disabled',true);
    expect(screen.getByText(/Revisa los tiempos/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Escuchar intervención activa'}));
    expect(props.onPreview).toHaveBeenCalledOnce();
    expect(props.onConfirm).not.toHaveBeenCalled();
  });
  it('delegates the voice group filter without applying a profile or starting audio',()=>{
    const {props,rerender}=setup();
    const filter=screen.getByRole('button',{name:'Revisar este grupo de voz'});
    expect(filter.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(filter);
    expect(props.onToggleSourceGroup).toHaveBeenCalledOnce();
    expect(props.onApplyProfile).not.toHaveBeenCalled();
    expect(props.onPreview).not.toHaveBeenCalled();
    expect(props.onConfirm).not.toHaveBeenCalled();
    rerender(<StudioFocusNavigation {...props} sourceGroupSelected/>);
    expect(screen.getByRole('button',{name:'Ver todos los grupos'}).getAttribute('aria-pressed')).toBe('true');
    rerender(<StudioFocusNavigation {...props} sourceGroupSelected editingDisabled/>);
    expect(screen.getByRole('button',{name:'Ver todos los grupos'})).toHaveProperty('disabled',true);
    rerender(<StudioFocusNavigation {...props} focusedTurn={turns[0]} focusIndex={0}/>);
    expect(screen.queryByRole('button',{name:'Revisar este grupo de voz'})).toBeNull();
  });
  it('delegates review, profile and player actions to separate callbacks',()=>{
    const {props,rerender}=setup();
    fireEvent.click(screen.getByRole('button',{name:'Confirmar y avanzar'}));
    fireEvent.click(screen.getByRole('button',{name:'Excluir y avanzar'}));
    fireEvent.click(screen.getByRole('button',{name:/Aplicar perfil a 2 turnos/}));
    expect(props.onConfirm).toHaveBeenCalledOnce();
    expect(props.onExclude).toHaveBeenCalledOnce();
    expect(props.onApplyProfile).toHaveBeenCalledOnce();
    const group=within(screen.getByRole('group',{name:'Reproducción en modo enfoque'}));
    expect(group.getByRole('slider').getAttribute('aria-valuetext')).toBe('10 segundos');
    fireEvent.click(group.getByRole('button',{name:'Retroceder audio 5 segundos'}));
    fireEvent.click(group.getByRole('button',{name:'Avanzar audio 5 segundos'}));
    fireEvent.change(group.getByRole('slider'),{target:{value:'30'}});
    fireEvent.click(group.getByRole('button',{name:'Pausar audio'}));
    expect(vi.mocked(props.onSkip).mock.calls).toEqual([[-5],[5]]);
    expect(props.onSeek).toHaveBeenCalledWith(30);
    expect(props.onPause).toHaveBeenCalledOnce();
    rerender(<StudioFocusNavigation {...props} focusedTurn={turns[2]} focusIndex={2} previewActive/>);
    expect(screen.getByRole('button',{name:'Siguiente intervención'})).toHaveProperty('disabled',true);
    expect(screen.getByRole('button',{name:'Detener fragmento activo'}).getAttribute('aria-pressed')).toBe('true');
  });
});
