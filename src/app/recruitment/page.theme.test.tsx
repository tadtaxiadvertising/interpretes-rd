import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ candidates: vi.fn(),auth:vi.fn(),profile:vi.fn() }));
vi.mock('@/lib/auth/actions',()=>({validateAction:m.auth}));
vi.mock('@/components/recruitment/CandidateGlobalSearch',()=>({CandidateGlobalSearch:()=> <div>Buscar en todo el directorio</div>}));
vi.mock('@/lib/prisma', () => ({
  default: { recruitmentCandidate: { findMany: m.candidates },userProfile:{findUnique:m.profile} },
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
  beforeEach(()=>{
    vi.resetAllMocks();
    m.auth.mockResolvedValue({user:{role:'admin',profileId:'profile-1'}});
    m.profile.mockResolvedValue({id:'profile-1',role:'admin'});
  });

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
  ] as const)('filters %s in the database before fetching a page of 50',async(view,where,heading)=>{
    m.candidates.mockResolvedValue([]);
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({view})}));
    expect(m.candidates).toHaveBeenCalledWith(expect.objectContaining({where,skip:0,take:51,orderBy:[{createdAt:'desc'},{id:'desc'}]}));
    expect(html).toContain(heading);
    expect(html).toContain('No hay expedientes en esta página.');
    expect(html).toContain('aria-current="page"');
  });
  it('distinguishes a failed database read from an empty directory',async()=>{
    m.candidates.mockRejectedValueOnce(new Error('synthetic database failure'));
    const log=vi.spyOn(console,'error').mockImplementation(()=>{});
    try{
      const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({})}));
      expect(html).toContain('No se pudo cargar el directorio.');
      expect(html).not.toContain('No hay expedientes en esta página.');
      expect(html).not.toContain('Exportar');
      expect(log).toHaveBeenCalledWith('Error fetching candidates from DB:','Error');
    }finally{log.mockRestore();}
  });

  it('preserves the view across pages and never renders the lookahead row',async()=>{
    m.candidates.mockResolvedValue(Array.from({length:51},(_,i)=>({
      id:100-i,name:i===50?'Lookahead private record':'Candidate '+i,email:'synthetic@example.test',
      telefono:null,pais:null,resultRoleplay:null,applications:[{status:'REJECTED'}],
    })));
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({view:'closed',page:'2'})}));
    expect(m.candidates).toHaveBeenCalledWith(expect.objectContaining({skip:50,take:51,where:{applications:{some:{status:{in:['HIRED','REJECTED','WITHDRAWN','EXPIRED']}}}}}));
    expect(html).toContain('Página 2');
    expect(html).toContain('/recruitment?view=closed&amp;page=3');
    expect(html).toContain('CSV de la página cargada');
    expect(html).not.toContain('Lookahead private record');
  });
  it('offers recovery navigation on an empty later page',async()=>{
    m.candidates.mockResolvedValue([]);
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({view:'active',page:'3'})}));
    expect(m.candidates).toHaveBeenCalledWith(expect.objectContaining({skip:100,take:51}));
    expect(html).toContain('/recruitment?view=active&amp;page=2');
    expect(html).toContain('Primera');
    expect(html).not.toContain('page=4');
  });

  it('opens one authorized candidate without scanning another directory page',async()=>{
    m.candidates.mockResolvedValue([{id:42,name:'Located candidate',email:'example@test.invalid',telefono:null,pais:null,resultRoleplay:null,applications:[{status:'HIRED'}]}]);
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({candidate:'42',page:'99',view:'active'})}));
    expect(m.auth).toHaveBeenCalledWith('admin');
    expect(m.profile).toHaveBeenCalledWith({where:{id:'profile-1'},select:{id:true,role:true}});
    expect(m.candidates).toHaveBeenCalledWith(expect.objectContaining({where:{id:42},skip:0,take:1}));
    expect(html).toContain('Expediente localizado');
    expect(html).toContain('Located candidate');
    expect(html).toContain('Volver al directorio');
    expect(html).not.toContain('Paginación de candidatos');
  });
  it('does not perform a broad query on malformed or repeated focus identifiers',async()=>{
    for(const candidate of ['0','abc',['1','2']]){
      const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({candidate})}));
      expect(html).toContain('Identificador de expediente inválido.');
    }
    expect(m.candidates).not.toHaveBeenCalled();
  });
  it('denies focused candidate reads without an authorized linked admin profile',async()=>{
    m.profile.mockResolvedValue({id:'profile-1',role:'candidate'});
    const html=renderToStaticMarkup(await RecruitmentPage({searchParams:Promise.resolve({candidate:'42'})}));
    expect(html).toContain('No se pudo cargar el directorio.');
    expect(m.candidates).not.toHaveBeenCalled();
    expect(html).not.toContain('Exportar');
  });

});
