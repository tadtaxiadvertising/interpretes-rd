import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ candidates: vi.fn() }));
vi.mock('@/lib/prisma', () => ({
  default: { recruitmentCandidate: { findMany: m.candidates } },
}));
vi.mock('@/components/AddCandidateButton', () => ({
  AddCandidateButton: () => <button type="button">Agregar</button>,
}));
vi.mock('@/components/ExportCandidatesButton', () => ({
  ExportCandidatesButton: () => <button type="button">Exportar</button>,
}));
vi.mock('@/components/CandidateActions', () => ({
  CandidateActions: () => <button type="button">Acciones</button>,
}));
import RecruitmentPage from './page';

describe('Recruitment administration theme layout', () => {
  beforeEach(() => m.candidates.mockReset());

  it('fits the candidate list in a horizontally scrollable region without changing data', async () => {
    m.candidates.mockResolvedValue([{
      id: 1, name: 'María Pérez', email: 'candidate@example.test',
      telefono: '8095550000', pais: 'República Dominicana',
      resultRoleplay: 80,
      applications: [{ status: 'INTERVIEW_PENDING' }],
    }]);
    const html = renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({})}));
    expect(html).toContain('min-w-[850px]');
    expect(html).toContain('max-w-full overflow-x-auto');
    expect(html).toContain('aria-label="Buscar candidatos"');
    expect(html).toContain('María Pérez');
    expect(html).toContain('candidate@example.test');
    expect(html).toContain('80%');
  });
  it.each([
    ['active',{applications:{some:{status:{notIn:['HIRED','REJECTED','WITHDRAWN','EXPIRED']}}}},'Candidaturas en proceso'],
    ['closed',{applications:{some:{status:{in:['HIRED','REJECTED','WITHDRAWN','EXPIRED']}}}},'Expedientes cerrados'],
    ['untracked',{applications:{none:{}}},'Candidatos sin postulación registrada'],
  ] as const)('filters %s in the database before taking the latest 50',async(view,where,heading)=>{
    m.candidates.mockResolvedValue([]);
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({view})}));
    expect(m.candidates).toHaveBeenCalledWith(expect.objectContaining({where,take:50,orderBy:[{createdAt:'desc'},{id:'desc'}]}));
    expect(html).toContain(heading);
    expect(html).toContain('No hay expedientes en esta vista.');
    expect(html).toContain('aria-current="page"');
  });
  it('distinguishes a failed database read from an empty directory',async()=>{
    m.candidates.mockRejectedValueOnce(new Error('synthetic database failure'));
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({})}));
      expect(html).toContain('No se pudo cargar el directorio.');
      expect(html).not.toContain('No hay expedientes en esta vista.');
      expect(html).not.toContain('Exportar');
      expect(log).toHaveBeenCalledWith('Error fetching candidates from DB:','Error');
    }finally{log.mockRestore();}
  });

});
