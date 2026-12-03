// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CustomRecipientPicker from './CustomRecipientPicker';

afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const people=Array.from({length:55},(_,i)=>({id:i+1,name:'Persona '+(i+1)}));
const response=(rows:unknown[])=>({ok:true,json:async()=>({success:true,data:{recipients:rows}})} as Response);

describe('custom recipient eligibility preview',()=>{
  it('keeps selections across pages and filters and sends only explicit IDs',async()=>{
    const fetcher=vi.fn().mockResolvedValue(response([{id:1,status:'eligible'},{id:26,status:'blocked'}]));
    vi.stubGlobal('fetch',fetcher);
    render(<CustomRecipientPicker type="selected-candidates" participants={people}/>);
    fireEvent.click(screen.getByRole('checkbox',{name:'Persona 1 ID 1'}));
    fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'Persona 26 ID 26'}));
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'55'}});
    const group=screen.getByRole('region',{name:'Destinatarios del grupo'});
    expect(within(group).getByText('Persona 1')).toBeTruthy();
    expect(within(group).getByText('Persona 26')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    expect(fetcher).toHaveBeenCalledOnce();
    const query=new URL(fetcher.mock.calls[0][0],'https://example.test').searchParams;
    expect(query.get('participantType')).toBe('selected-candidates');
    expect(query.getAll('participantId')).toEqual(['1','26']);
    expect(within(group).getByText('Sesión anterior bloqueante')).toBeTruthy();
    expect(screen.getByRole('status',{name:'Resultado de elegibilidad del grupo'}).textContent).toContain('1 elegibles de 2');
    fireEvent.click(within(group).getByRole('button',{name:'Quitar Persona 1'}));
    expect(screen.queryByRole('status',{name:'Resultado de elegibilidad del grupo'})).toBeNull();
  });
  it('ignores an old response after the group changes even when fetch does not honor abort',async()=>{
    let finish!:(value:Response)=>void;
    const fetcher=vi.fn().mockImplementation(()=>new Promise<Response>(resolve=>{finish=resolve;}));
    vi.stubGlobal('fetch',fetcher);
    render(<CustomRecipientPicker type="selected-interpreters" participants={people.slice(0,3)}/>);
    fireEvent.click(screen.getByRole('checkbox',{name:'Persona 1 ID 1'}));
    fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'Persona 2 ID 2'}));
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async()=>{finish(response([{id:1,status:'eligible'}]));});
    expect(screen.queryByRole('status',{name:'Resultado de elegibilidad del grupo'})).toBeNull();
    expect(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'})).toHaveProperty('disabled',false);
  });
  it('rejects a response containing a recipient outside the selection',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(response([{id:99,status:'eligible'}])));
    render(<CustomRecipientPicker type="selected-candidates" participants={people.slice(0,1)}/>);
    fireEvent.click(screen.getByRole('checkbox',{name:'Persona 1 ID 1'}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    expect(screen.getByRole('alert').textContent).toContain('No se pudo verificar');
    expect(screen.queryByRole('status',{name:'Resultado de elegibilidad del grupo'})).toBeNull();
  });
  it('limits selections to 50 and never submits an empty group',()=>{
    const fetcher=vi.fn();
    vi.stubGlobal('fetch',fetcher);
    render(<CustomRecipientPicker type="selected-candidates" participants={people}/>);
    expect(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'})).toHaveProperty('disabled',true);
    for(const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));
    for(const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));
    expect(screen.getByRole('checkbox',{name:'Persona 51 ID 51'})).toHaveProperty('disabled',true);
    expect(screen.getByText('Selección actual (50)')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
