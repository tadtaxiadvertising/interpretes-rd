// @vitest-environment jsdom
import { cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
const m=vi.hoisted(()=>({search:vi.fn()}));
vi.mock('@/app/actions/recruitment-directory-search',()=>({searchCandidateDirectory:m.search}));
import { CandidateGlobalSearch } from './CandidateGlobalSearch';
const row={id:42,name:'María Pérez',email:'example@test.invalid',telefono:null,pais:null,applicationStatus:'REJECTED'};
afterEach(cleanup);
describe('global candidate search interaction',()=>{
  beforeEach(()=>m.search.mockReset());
  it('queries only on explicit submit and links directly to the authorized record',async()=>{
    m.search.mockResolvedValue({ok:true,rows:[row],page:1,hasNext:true});
    render(<CandidateGlobalSearch/>);
    fireEvent.change(screen.getByRole('searchbox',{name:'Buscar en todo el directorio'}),{target:{value:'María Pérez'}});
    expect(m.search).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Buscar'}));
    await waitFor(()=>expect(screen.getByRole('link',{name:'Abrir expediente de María Pérez'}).getAttribute('href')).toBe('/recruitment?candidate=42'));
    expect(m.search).toHaveBeenCalledExactlyOnceWith({query:'María Pérez',page:1});
    m.search.mockResolvedValue({ok:true,rows:[],page:2,hasNext:false});
    fireEvent.click(screen.getByRole('button',{name:'Siguiente'}));
    await waitFor(()=>expect(screen.getByText('No se encontraron coincidencias en esta página.')).toBeTruthy());
    expect(m.search).toHaveBeenLastCalledWith({query:'María Pérez',page:2});
    fireEvent.click(screen.getByRole('button',{name:'Limpiar'}));
    expect(screen.queryByText('No se encontraron coincidencias en esta página.')).toBeNull();
  });
  it('distinguishes errors and clears obsolete results when editing',async()=>{
    m.search.mockResolvedValue({ok:false,reason:'unavailable'});
    render(<CandidateGlobalSearch/>);
    const field=screen.getByRole('searchbox');
    fireEvent.change(field,{target:{value:'candidate'}});
    fireEvent.click(screen.getByRole('button',{name:'Buscar'}));
    await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('No se pudo completar'));
    fireEvent.change(field,{target:{value:'another'}});
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
