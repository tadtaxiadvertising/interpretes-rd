// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StudioTranscriptLanes from './StudioTranscriptLanes';
afterEach(cleanup);

const cues = [
  {start:0,end:2,text:'Hello',speaker:'Cliente (en)'},
  {start:2,end:4,text:'Hola',speaker:'Intérprete (es)'},
  {start:4,end:6,text:'Sí',speaker:'Hispanohablante (es)'},
  {start:6,end:8,text:'Yes',speaker:null},
  {start:8,end:10,text:'Question',speaker:'Nurse (en)'},
];
describe('transcript role review lanes',()=>{
  it('groups bilingual interpreter and legacy client roles without guessing unknown voices',()=>{
    const listen=vi.fn();
    render(<StudioTranscriptLanes cues={cues} visible={cues.map((cue,index)=>({cue,index}))} chosen={[0,2,4]} activeIndex={-1} duration={10} playhead={1} onListen={listen}/>);
    expect(within(screen.getByRole('group',{name:'Pista: Cliente'})).getAllByRole('button')).toHaveLength(2);
    expect(within(screen.getByRole('group',{name:'Pista: Intérprete original'})).getByRole('button')).toBeTruthy();
    expect(within(screen.getByRole('group',{name:'Pista: Sin identificar'})).getByRole('button')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Escuchar pista, turno 2'}));
    expect(listen).toHaveBeenCalledWith(cues[1],1);
    expect(screen.getByText('2/2 seleccionados')).toBeTruthy();
  });
  it('renders only visible cues while retaining whole-transcript counts',()=>{
    render(<StudioTranscriptLanes cues={cues} visible={[{cue:cues[3],index:3}]} chosen={[0,4]} activeIndex={3} duration={10} playhead={7} onListen={vi.fn()}/>);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button',{name:'Escuchar pista, turno 4'}).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('2/2 seleccionados')).toBeTruthy();
  });
});
