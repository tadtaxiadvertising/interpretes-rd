// @vitest-environment jsdom
import { cleanup,render,screen } from '@testing-library/react';
import { afterEach,describe,expect,it } from 'vitest';
import TranscriptionUsagePanel from './transcription-usage';
afterEach(cleanup);
describe('AI budget monitor',()=>{
  it('does not represent unavailable or disabled ledgers as zero usage',()=>{
    render(<TranscriptionUsagePanel usage={{audio:{status:'unavailable'},text:{status:'disabled'}}}/>);
    expect(screen.getByText(/Registro no disponible/)).toBeTruthy();
    expect(screen.getByText('Monitor desactivado.')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
  it('clamps remaining budget and displays over-limit reservations',()=>{
    render(<TranscriptionUsagePanel usage={{audio:{status:'available',asOf:'2026-11-30T04:00:00Z',metrics:[{label:'Última hora',reserved:120,limit:60,unit:'seconds'}]},text:{status:'disabled'}}}/>);
    expect(screen.getByText(/Presupuesto local agotado.*200 %/)).toBeTruthy();
    const bar=screen.getByRole('progressbar',{name:'Audio · Última hora'}) as HTMLProgressElement;
    expect(bar.value).toBe(60);
  });
  it('shows unknown budget without estimating remaining capacity',()=>{
    render(<TranscriptionUsagePanel usage={{audio:{status:'available',asOf:'2026-11-30T04:00:00Z',metrics:[{label:'Última hora',reserved:0,limit:null,unit:'seconds'}]},text:{status:'disabled'}}}/>);
    expect(screen.getByText(/Límite sin configurar/)).toBeTruthy();
    expect(screen.getByText('Disponible: no confirmado')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});
