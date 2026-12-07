// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CandidateDirectoryResults } from './CandidateDirectoryResults';

afterEach(cleanup);
describe('CandidateDirectoryResults',()=>{
  it('filters the current slice and can clear a search without changing records',()=>{
    render(<CandidateDirectoryResults heading="Expedientes cerrados" rows={[
      {id:1,searchText:'María Pérez Rechazado',content:<td>María Pérez</td>},
      {id:2,searchText:'José García Retirado',content:<td>José García</td>},
    ]}/>);
    const search=screen.getByRole('searchbox',{name:'Buscar candidatos'});
    expect(screen.getByText('2 de 2 expedientes cargados · hasta 50 por página')).toBeTruthy();
    fireEvent.change(search,{target:{value:'maria rechazado'}});
    expect(screen.getByText('María Pérez')).toBeTruthy();
    expect(screen.queryByText('José García')).toBeNull();
    expect(screen.getByText('1 de 2 expedientes cargados · hasta 50 por página')).toBeTruthy();
    fireEvent.change(search,{target:{value:'sin coincidencia'}});
    expect(screen.getByText('No hay coincidencias en los expedientes cargados.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Limpiar búsqueda'}));
    expect(screen.getByText('José García')).toBeTruthy();
    expect(screen.getByText('2 de 2 expedientes cargados · hasta 50 por página')).toBeTruthy();
  });
  it('shows a distinct empty-view state',()=>{
    render(<CandidateDirectoryResults heading="Expedientes cerrados" rows={[]}/>);
    expect(screen.getByText('No hay expedientes en esta página.')).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Limpiar búsqueda'})).toBeNull();
  });
});
