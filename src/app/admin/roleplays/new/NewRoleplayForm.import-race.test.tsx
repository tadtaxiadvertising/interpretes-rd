// @vitest-environment jsdom
import type { MouseEventHandler, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareRoleplayManifestImport } from '@/lib/roleplay-manifest-import';
import { extractStudioZip } from '@/lib/roleplay-studio/zip';
import { extractExternalStudioZip } from '@/lib/roleplay-studio/external-zip';
import NewRoleplayForm from './NewRoleplayForm';
import { advanceProductionTransfer, productionStatus, trackProductionTransfer } from '@/lib/roleplay-studio/production-tracking';
import { stageStudioHandoff, peekStudioHandoff, stageLocalWavHandoff, peekLocalWavHandoff, clearStudioHandoff } from '@/lib/roleplay-studio/assignment-handoff';

vi.mock('next/link', () => ({
  default: ({ href, children, onClick }: { href: string; children: ReactNode; onClick?: MouseEventHandler<HTMLAnchorElement> }) =>
    <a href={href} onClick={onClick}>{children}</a>,
}));
vi.mock('./ScenarioCard', () => ({
  ScenarioCard: ({ scenario, startCollapsed }: { scenario: { id: string; title: string; durationLimitSec: number }; startCollapsed?: boolean }) =>
    <div data-testid="draft-scenario"
      data-draft-id={scenario.id}
      data-initially-collapsed={String(Boolean(startCollapsed))}
      data-duration-limit={scenario.durationLimitSec}>
      {scenario.title || 'Borrador'}
    </div>,
}));
vi.mock('@/lib/roleplay-manifest-import', () => ({
  prepareRoleplayManifestImport: vi.fn(),
}));
vi.mock('@/lib/roleplay-studio/zip', () => ({ extractStudioZip: vi.fn() }));
vi.mock('@/lib/roleplay-studio/external-zip', () => ({ extractExternalStudioZip: vi.fn() }));

describe('Admin roleplay import concurrency', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:validated-mp3'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => { cleanup(); clearStudioHandoff(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const chooseManifest = () => {
    fireEvent.change(screen.getByLabelText(/Importar roleplay preparado/i), {
      target: {
        files: [new File(['{}'], 'manifest.json', { type: 'application/json' })],
      },
    });
  };

  it('never publishes a custom preview group and restores individual assignment when switching modes',async()=>{
    const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({success:true,data:{recipients:[{id:17,status:'eligible'}]}})});
    vi.stubGlobal('fetch',fetcher);
    render(<NewRoleplayForm interpreters={[{id:12,name:'Intérprete de prueba'}]} candidates={[{id:17,name:'Candidata de prueba'}]}/>);
    fireEvent.click(screen.getByRole('button',{name:'Grupo de candidatos (vista previa)'}));
    fireEvent.click(screen.getByRole('checkbox',{name:/Candidata de prueba/}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    const publish=screen.getByRole('button',{name:'Publicación personalizada aún no habilitada'});
    expect(publish).toHaveProperty('disabled',true);
    fireEvent.click(publish);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toContain('participantType=selected-candidates&participantId=17');
    expect(fetcher.mock.calls[0][1].method).toBeUndefined();
    fireEvent.click(screen.getByRole('button',{name:'Intérprete',exact:true}));
    expect(screen.queryByRole('region',{name:'Selección de grupo personalizado'})).toBeNull();
    expect(screen.getByRole('button',{name:'Crear roleplay'})).toHaveProperty('disabled',false);
    expect(screen.getByLabelText(/Destinatario ·/)).toHaveProperty('value','');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  const customTemplate = {id:'template-custom',fingerprint:'a'.repeat(64),scenarios:[{title:'Consulta de prueba',durationLimitSec:120,scriptPrompt:''}]};

  it('publishes only explicitly selected recipients after preview and confirmation',async()=>{
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{recipients:[{id:17,status:'eligible'},{id:19,status:'blocked'}]}})})
      .mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{bulk:true,requestedCount:2,createdCount:1,skippedCount:1,unavailableCount:0,scenarioCount:1,sessionIds:['session-17']}})});
    vi.stubGlobal('fetch',fetcher);
    render(<NewRoleplayForm interpreters={[]} candidates={[{id:17,name:'Ana'},{id:19,name:'María'},{id:23,name:'Otra persona'}]} librarySource={customTemplate} customGroupPublicationEnabled/>);
    fireEvent.click(screen.getByRole('button',{name:'Grupo de candidatos',exact:true}));
    const publish=screen.getByRole('button',{name:'Crear para grupo seleccionado'});
    expect(publish).toHaveProperty('disabled',true);
    fireEvent.click(screen.getByRole('checkbox',{name:'María ID 19'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'Ana ID 17'}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    expect(publish).toHaveProperty('disabled',false);
    fireEvent.click(publish);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('2 destinatarios seleccionados'));
    expect(fetcher).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true);
    await act(async()=>{fireEvent.click(publish);});
    expect(fetcher).toHaveBeenCalledTimes(2);
    const body=fetcher.mock.calls[1][1].body as FormData;
    expect(body.get('participantType')).toBe('selected-candidates');
    expect(body.getAll('selectedParticipantId')).toEqual(['17','19']);
    expect(body.has('participantId')).toBe(false);
    expect(body.has('scenarioAudios')).toBe(false);
    expect(body.get('librarySessionId')).toBe('template-custom');
    expect(screen.getByText(/1 sesiones creadas · 1 omitidas · 0 no disponibles de 2 seleccionados/)).toBeTruthy();
  });

  it('invalidates a verified group after editing the selection and blocks an incoherent publication result',async()=>{
    vi.spyOn(window,'confirm').mockReturnValue(true);
    const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{recipients:[{id:17,status:'eligible'}]}})})
      .mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{recipients:[{id:17,status:'eligible'},{id:19,status:'eligible'}]}})})
      .mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{bulk:true,requestedCount:2,createdCount:3,skippedCount:0,unavailableCount:0,scenarioCount:1,sessionIds:['a','b','c']}})});
    vi.stubGlobal('fetch',fetcher);
    render(<NewRoleplayForm interpreters={[{id:17,name:'Ana'},{id:19,name:'María'}]} candidates={[]} librarySource={customTemplate} customGroupPublicationEnabled/>);
    fireEvent.click(screen.getByRole('button',{name:'Grupo de intérpretes',exact:true}));
    const publish=screen.getByRole('button',{name:'Crear para grupo seleccionado'});
    fireEvent.click(screen.getByRole('checkbox',{name:'Ana ID 17'}));
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    expect(publish).toHaveProperty('disabled',false);
    fireEvent.click(screen.getByRole('checkbox',{name:'María ID 19'}));
    expect(publish).toHaveProperty('disabled',true);
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Comprobar elegibilidad del grupo'}));});
    await act(async()=>{fireEvent.click(publish);});
    expect(screen.getByText(/El grupo queda bloqueado tras un resultado incierto/)).toBeTruthy();
    expect(publish).toHaveProperty('disabled',true);
    fireEvent.click(publish);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const body=fetcher.mock.calls[2][1].body as FormData;
    expect(body.getAll('selectedParticipantId')).toEqual(['17','19']);
    expect(body.get('participantType')).toBe('selected-interpreters');
  });

  it('finds recipients by exact internal ID and retains the chosen recipient across search reset', () => {
    const request=vi.fn();
    vi.stubGlobal('fetch',request);
    render(<NewRoleplayForm interpreters={[{id:17,name:'María de prueba'},{id:170,name:'Otro destinatario'}]} candidates={[]}/>);
    const search=screen.getByLabelText('Buscar intérprete');
    fireEvent.change(search,{target:{value:'17'}});
    expect(screen.getByText('1 de 2 destinatarios coinciden con la búsqueda.')).toBeTruthy();
    expect(screen.queryByRole('option',{name:'Otro destinatario'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Seleccionar a María de prueba'}));
    fireEvent.change(search,{target:{value:'otro'}});
    expect(screen.getByLabelText(/Destinatario ·/)).toHaveProperty('value','17');
    expect(screen.getByText(/La selección anterior se conserva/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Limpiar búsqueda'}));
    expect(search).toHaveProperty('value','');
    expect(screen.getByLabelText(/Destinatario ·/)).toHaveProperty('value','17');
    expect(screen.getByText('2 de 2 destinatarios disponibles en la lista.')).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('validates a same-tab Studio transfer automatically without creating a session', async () => {
    const file = new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    stageStudioHandoff('test-transfer', file);
    const trackedKey = '1'.repeat(64);
    trackProductionTransfer('test-transfer', trackedKey);
    vi.mocked(extractStudioZip).mockResolvedValueOnce([audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Desde Studio', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await act(async () => { render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer="test-transfer" />); });
    expect(extractStudioZip).toHaveBeenCalledWith(file);
    expect(prepareRoleplayManifestImport).toHaveBeenCalledWith([audio]);
    expect(screen.getByText('Desde Studio')).toBeTruthy();
    expect(screen.getByText(/Paquete de Audio Studio verificado/)).toBeTruthy();
    expect(peekStudioHandoff('test-transfer')).toBeNull();
    expect(productionStatus(trackedKey)).toBe('verified');
    const next = screen.getByRole('button',{name:'Elegir destinatario'});
    expect(screen.getByText(/1 escenarios verificados/)).toBeTruthy();
    fireEvent.click(next);
    expect(document.activeElement?.id).toBe('roleplay-recipient-heading');
    expect(screen.getByRole('combobox',{name:/Destinatario/})).toHaveProperty('value','');
    expect(screen.getByText('Desde Studio')).toBeTruthy();
    expect(prepareRoleplayManifestImport).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    const returnLink=screen.getByRole('link',{name:'Volver al proyecto maestro sin asignar'});
    expect(returnLink.getAttribute('href')).toBe('/admin/roleplays/studio?return=assignment#studio-source');
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    expect(fireEvent.click(returnLink)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('descartará los cambios'));
    expect(screen.getByText('Desde Studio')).toBeTruthy();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(['unconfirmed', 'created'] as const)('asks before creating a new assignment for a package with prior %s production', async status => {
    const token = 'prior-' + status;
    const key = (status === 'created' ? 'c' : 'd').repeat(64);
    const zip = new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    trackProductionTransfer(token, key);
    advanceProductionTransfer(token, status);
    stageStudioHandoff(token, zip);
    vi.mocked(extractStudioZip).mockResolvedValueOnce([audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Paquete previo', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);
    const request = vi.fn().mockResolvedValue({
      json: async () => ({ success: true, data: { bulk: false, inviteLink: '/roleplays/new-assignment' } }),
    });
    vi.stubGlobal('fetch', request);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => { render(<NewRoleplayForm interpreters={[{id: 1, name: 'Intérprete de prueba'}]} candidates={[]} studioTransfer={token} />); });
    expect(screen.getByRole('region', { name: 'Asignación anterior de Audio Studio' })).toBeTruthy();
    expect(productionStatus(key)).toBe(status);
    fireEvent.change(screen.getByLabelText(/Destinatario/), { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear roleplay' })); });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('¿Confirmas iniciar una nueva asignación?'));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByText('Paquete previo')).toBeTruthy();
    confirm.mockReturnValue(true);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear roleplay' })); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByText('¡Roleplay creado correctamente!')).toBeTruthy();
    const continuation = screen.getByRole('region',{name:'Continuar proyecto de Audio Studio'});
    expect(continuation.textContent).toContain('recupera el respaldo local autorizado o abre el JSON maestro');
    expect(continuation.textContent).toContain('La grabación no se conserva al salir del editor');
    expect(screen.getByRole('link',{name:'Volver a Audio Studio'}).getAttribute('href')).toBe('/admin/roleplays/studio?return=assignment#studio-source');
    expect(productionStatus(key)).toBe('created');
  });

  it('does not prompt for prior production on the first tracked assignment', async () => {
    const token = 'first-production-assignment';
    const zip = new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    trackProductionTransfer(token, 'e'.repeat(64));
    stageStudioHandoff(token, zip);
    vi.mocked(extractStudioZip).mockResolvedValueOnce([audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Paquete nuevo', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);
    const request = vi.fn().mockResolvedValue({
      json: async () => ({ success: true, data: { bulk: false, inviteLink: '/roleplays/first-assignment' } }),
    });
    vi.stubGlobal('fetch', request);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => { render(<NewRoleplayForm interpreters={[{id: 1, name: 'Intérprete de prueba'}]} candidates={[]} studioTransfer={token} />); });
    expect(screen.queryByRole('region', { name: 'Asignación anterior de Audio Studio' })).toBeNull();
    fireEvent.change(screen.getByLabelText(/Destinatario/), { target: { value: '1' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Crear roleplay' })); });
    expect(confirm).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('interrupts a Studio ZIP verification and retries without consuming the package or applying stale results', async () => {
    const zip = new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    stageStudioHandoff('retry-transfer', zip);
    let finishOld!: (files: File[]) => void;
    vi.mocked(extractStudioZip).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    vi.mocked(extractStudioZip).mockResolvedValueOnce([audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Reintento verificado', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer="retry-transfer" />);
    const originalId = screen.getByTestId('draft-scenario').getAttribute('data-draft-id');
    fireEvent.click(screen.getByRole('button', { name: 'Interrumpir verificación' }));
    expect(screen.getByText(/Verificación interrumpida/)).toBeTruthy();
    expect(screen.getByTestId('draft-scenario').getAttribute('data-draft-id')).toBe(originalId);
    expect(peekStudioHandoff('retry-transfer')).toBe(zip);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cargar paquete de Audio Studio' }));
    });
    expect(screen.getByText('Reintento verificado')).toBeTruthy();
    expect(peekStudioHandoff('retry-transfer')).toBeNull();
    await act(async () => { finishOld([audio]); });
    expect(prepareRoleplayManifestImport).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Reintento verificado')).toBeTruthy();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects a verified ZIP after the same token is restaged with a different package', async () => {
    const token = 'restaged-transfer';
    const original = new File(['a'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const replacement = new File(['b'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    stageStudioHandoff(token, original);
    let finish!: (files: File[]) => void;
    vi.mocked(extractStudioZip).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Paquete antiguo', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);

    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer={token} />);
    const draftId = screen.getByTestId('draft-scenario').getAttribute('data-draft-id');
    expect(screen.getByRole('button', { name: 'Interrumpir verificación' })).toBeTruthy();
    clearStudioHandoff(token);
    stageStudioHandoff(token, replacement);

    await act(async () => { finish([audio]); });

    expect(screen.getByText(/El paquete temporal caducó o cambió durante la verificación/)).toBeTruthy();
    expect(screen.queryByText('Paquete antiguo')).toBeNull();
    expect(screen.getByTestId('draft-scenario').getAttribute('data-draft-id')).toBe(draftId);
    expect(peekStudioHandoff(token)).toBe(replacement);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:validated-mp3');
  });
  it('preserves the handoff and releases partial previews when preview allocation fails', async () => {
    const token = 'preview-allocation-failure';
    const zip = new File(['x'.repeat(22)], 'roleplay-studio.zip', { type: 'application/zip' });
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    stageStudioHandoff(token, zip);
    vi.mocked(extractStudioZip).mockResolvedValueOnce([audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([
      { title: 'Primer escenario', baseAudioFile: audio, durationLimitSec: 120, scriptPrompt: '', sha256: 'a'.repeat(64) },
      { title: 'Segundo escenario', baseAudioFile: audio, durationLimitSec: 120, scriptPrompt: '', sha256: 'b'.repeat(64) },
    ]);
    vi.mocked(URL.createObjectURL).mockReturnValueOnce('blob:first-preview').mockImplementationOnce(() => {
      throw new Error('Preview allocation failed');
    });
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer={token} />);
    const draftId = screen.getByTestId('draft-scenario').getAttribute('data-draft-id');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(screen.getByText('Preview allocation failed')).toBeTruthy();
    expect(screen.getByTestId('draft-scenario').getAttribute('data-draft-id')).toBe(draftId);
    expect(screen.queryByText('Primer escenario')).toBeNull();
    expect(peekStudioHandoff(token)).toBe(zip);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:first-preview');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('imports local WAV cuts without a ZIP reader or automatic publication', async () => {
    const manifest = new File(['{}'], 'manifest.json', { type: 'application/json' });
    const audio = new File(['x'.repeat(48)], 'segment-01.wav', { type: 'audio/wav' });
    stageLocalWavHandoff('local-wav', [manifest, audio]);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Corte local', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', studioLanguage: 'en', studioTurn: 1, sha256: 'a'.repeat(64),
    }]);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await act(async () => { render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer="local-wav" />); });
    expect(prepareRoleplayManifestImport).toHaveBeenCalledWith([manifest, audio], { localWav: true });
    expect(extractStudioZip).not.toHaveBeenCalled();
    expect(extractExternalStudioZip).not.toHaveBeenCalled();
    expect(screen.getByText('Corte local')).toBeTruthy();
    expect(peekLocalWavHandoff('local-wav')).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('leaves the form usable when the transfer no longer exists', () => {
    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer="expired" />);
    expect(screen.getByText(/paquete temporal ya no está disponible/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Elegir destinatario'})).toBeNull();
    expect(screen.getByTestId('draft-scenario')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cargar paquete de Audio Studio' })).toBeNull();
    expect(screen.getByRole('link', { name: /Recuperar proyecto en Audio Studio/ }).getAttribute('href')).toBe('/admin/roleplays/studio');
    expect(screen.getByRole('link', { name: /Consultar sesiones existentes/ }).getAttribute('href')).toBe('/admin/roleplays');
    expect(prepareRoleplayManifestImport).not.toHaveBeenCalled();
  });

  it('allows a manually recovered package without marking the expired transfer verified', async () => {
    const token = 'expired-manual-recovery';
    const key = '8'.repeat(64);
    trackProductionTransfer(token, key);
    const audio = new File(['ID3'], 'segment-01.mp3', { type: 'audio/mpeg' });
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Paquete recuperado manualmente', baseAudioFile: audio, durationLimitSec: 120,
      scriptPrompt: '', sha256: 'a'.repeat(64),
    }]);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer={token} />);
    await act(async () => { chooseManifest(); });
    expect(screen.getByText('Paquete recuperado manualmente')).toBeTruthy();
    expect(screen.getByText(/no se ha recuperado el seguimiento de la transferencia anterior/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Recuperación de transferencia de Audio Studio' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cargar paquete de Audio Studio' })).toBeNull();
    expect(productionStatus(key)).toBe('transferred');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps recovery guidance after a failed manual import', async () => {
    vi.mocked(prepareRoleplayManifestImport).mockRejectedValueOnce(new Error('Manifiesto no válido'));
    render(<NewRoleplayForm interpreters={[]} candidates={[]} studioTransfer="expired-invalid" />);
    await act(async () => { chooseManifest(); });
    expect(screen.getByText(/Manifiesto no válido/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Recuperación de transferencia de Audio Studio' })).toBeTruthy();
    expect(screen.getByTestId('draft-scenario')).toBeTruthy();
  });

  it('provides a direct path to prepare a valid ZIP in Audio Studio', () => {
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    const link = screen.getByRole('link', { name: 'Preparar paquete en Audio Studio' });
    expect(link.getAttribute('href')).toBe('/admin/roleplays/studio');
    expect(screen.getByText(/JSON de proyecto guardan/)).toBeTruthy();
  });

  it('does not replace an edited draft when an earlier SHA-256 import resolves', async () => {
    let resolve!: (scenarios: Array<{
      title: string;
      baseAudioFile: File;
      durationLimitSec: number;
      scriptPrompt: string;
      sha256: string;
    }>) => void;
    vi.mocked(prepareRoleplayManifestImport).mockImplementationOnce(
      () => new Promise(result => { resolve = result; }),
    );
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);

    chooseManifest();
    expect(screen.getAllByRole('status').some(status=>status.textContent?.includes('Verificando archivos'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Añadir escenario/i }));
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(2);
    expect(screen.getByText(/Importación descartada/i)).toBeTruthy();

    await act(async () => {
      resolve([{
        title: 'Importación obsoleta',
        baseAudioFile: new File(['ID3'], 'fragment.mp3', { type: 'audio/mpeg' }),
        durationLimitSec: 120,
        scriptPrompt: '',
        sha256: 'a'.repeat(64),
      }]);
    });
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(2);
    expect(screen.queryByText('Importación obsoleta')).toBeNull();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.queryByText(/Verificando archivos/)).toBeNull();
  });

  it('imports scenarios successfully when the admin does not edit the draft', async () => {
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Segmento aprobado',
      baseAudioFile: new File(['ID3'], 'fragment.mp3', { type: 'audio/mpeg' }),
      durationLimitSec: 120,
      scriptPrompt: '',
      sha256: 'b'.repeat(64),
    }]);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => { chooseManifest(); });

    expect(screen.getByText('Segmento aprobado')).toBeTruthy();
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(1);
    expect(screen.getByText('1 de 1')).toBeTruthy();
    expect(screen.queryByText(/Verificando archivos/)).toBeNull();
  });

  it('does not ask for confirmation when importing into an untouched form', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Importación inicial',
      baseAudioFile: new File(['ID3'], 'initial.mp3', { type: 'audio/mpeg' }),
      durationLimitSec: 120,
      scriptPrompt: '',
      sha256: 'c'.repeat(64),
    }]);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => { chooseManifest(); });
    expect(screen.getByText('Importación inicial')).toBeTruthy();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('preserves an edited draft when a valid ZIP import is declined and allows explicit retry', async () => {
    const prepared = [{
      title: 'Escenario importado',
      baseAudioFile: new File(['ID3'], 'prepared.mp3', { type: 'audio/mpeg' }),
      durationLimitSec: 120,
      scriptPrompt: '',
      sha256: 'd'.repeat(64),
    }];
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValue(prepared);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Añadir escenario/i }));
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(2);

    await act(async () => { chooseManifest(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(2);
    expect(screen.getByText(/Importación cancelada/)).toBeTruthy();
    expect(URL.createObjectURL).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await act(async () => { chooseManifest(); });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(1);
    expect(screen.getByText('Escenario importado')).toBeTruthy();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('shows large verified ZIP imports in compact mode without collapsing the initial manual scenario', async () => {
    const imported = Array.from({ length: 4 }, (_, index) => ({
      title: `Intervención importada ${index + 1}`,
      baseAudioFile: new File(['ID3'], `clip-${index + 1}.mp3`, { type: 'audio/mpeg' }),
      durationLimitSec: 120,
      scriptPrompt: '',
      sha256: String(index + 1).repeat(64),
    }));
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce(imported);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    expect(screen.getByTestId('draft-scenario').getAttribute('data-initially-collapsed')).toBe('false');

    await act(async () => { chooseManifest(); });
    const cards = screen.getAllByTestId('draft-scenario');
    expect(cards).toHaveLength(4);
    expect(cards.map(card => card.getAttribute('data-initially-collapsed')))
      .toEqual(['true', 'true', 'true', 'true']);
  });

  it('sets a response limit only on scenarios using the default and preserves individually configured limits', async () => {
    const prepared = [0, 180, 0].map((durationLimitSec, index) => ({
      title: `Intervención ${index + 1}`,
      baseAudioFile: new File(['ID3'], `clip-${index + 1}.mp3`, { type: 'audio/mpeg' }),
      durationLimitSec,
      scriptPrompt: `Guion ${index + 1}`,
      sha256: String(index + 1).repeat(64),
    }));
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce(prepared);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => { chooseManifest(); });
    const durationValues = () => screen.getAllByTestId('draft-scenario')
      .map(card => card.getAttribute('data-duration-limit'));
    expect(durationValues()).toEqual(['0', '180', '0']);

    fireEvent.change(screen.getByLabelText(/Tiempo de respuesta para 2 escenarios sin límite personalizado/), {
      target: { value: '90' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar solo a los sin configurar' }));
    expect(durationValues()).toEqual(['90', '180', '90']);
    expect(screen.queryByRole('button', { name: 'Aplicar solo a los sin configurar' })).toBeNull();
    expect(screen.getByText('Intervención 1')).toBeTruthy();
    expect(screen.getByText('Intervención 3')).toBeTruthy();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);
  });

  it('offers the same duration shortcut for manually added empty scenarios', () => {
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    expect(screen.queryByRole('button', { name: 'Aplicar solo a los sin configurar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Añadir escenario/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar solo a los sin configurar' }));
    expect(screen.getAllByTestId('draft-scenario')
      .map(card => card.getAttribute('data-duration-limit'))).toEqual(['120', '120']);
  });

  it('keeps existing previews and draft identity when the same verified package is selected again', async () => {
    const prepared = [{
      title: 'Importación idéntica',
      baseAudioFile: new File(['ID3'], 'clip.mp3', { type: 'audio/mpeg' }),
      durationLimitSec: 120,
      scriptPrompt: 'Instrucciones editoriales',
      sha256: 'a'.repeat(64),
    }];
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValue(prepared);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => { chooseManifest(); });
    const originalId = screen.getByTestId('draft-scenario').getAttribute('data-draft-id');

    await act(async () => { chooseManifest(); });
    expect(prepareRoleplayManifestImport).toHaveBeenCalledTimes(2);
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByTestId('draft-scenario').getAttribute('data-draft-id')).toBe(originalId);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    expect(screen.getByText(/Este paquete ya está importado y no tiene cambios/)).toBeTruthy();
  });

  it('treats edited response limits as work to preserve instead of skipping a repeated package', async () => {
    const prepared = [0, 180, 0].map((durationLimitSec, index) => ({
      title: `Escenario ${index + 1}`,
      baseAudioFile: new File(['ID3'], `clip-${index + 1}.mp3`, { type: 'audio/mpeg' }),
      durationLimitSec, scriptPrompt: '',
      sha256: String(index + 1).repeat(64),
    }));
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValue(prepared);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => { chooseManifest(); });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar solo a los sin configurar' }));
    const currentDurations = () => screen.getAllByTestId('draft-scenario')
      .map(card => card.getAttribute('data-duration-limit'));
    expect(currentDurations()).toEqual(['120', '180', '120']);

    await act(async () => { chooseManifest(); });
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.getByText(/Importación cancelada/)).toBeTruthy();
    expect(currentDurations()).toEqual(['120', '180', '120']);
    expect(screen.queryByText(/Este paquete ya está importado/)).toBeNull();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(3);
  });

  const template = {
    id: 'library-safe',
    fingerprint: 'a'.repeat(64),
    scenarios: [{ title: 'Escenario verificado', durationLimitSec: 120, scriptPrompt: '' }],
  };

  it('submits only once when create is activated twice before a response', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const request = vi.fn((_url: string, _options: RequestInit) => pending);
    vi.stubGlobal('fetch', request);
    render(<NewRoleplayForm
      interpreters={[{ id: 1, name: 'Intérprete de prueba' }]}
      candidates={[]}
      librarySource={template}
    />);
    fireEvent.change(screen.getByLabelText(/Destinatario/), { target: { value: '1' } });
    const create = screen.getByRole('button', { name: 'Asignar plantilla' });

    await act(async () => {
      fireEvent.click(create);
      fireEvent.click(create);
    });
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0];
    expect(url).toBe('/api/admin/roleplays');
    expect(options.method).toBe('POST');
    const fields = options.body as FormData;
    expect(fields.get('participantId')).toBe('1');
    expect(fields.get('librarySessionId')).toBe('library-safe');

    await act(async () => {
      finish({ json: async () => ({
        success: true, data: { bulk: false, inviteLink: '/roleplays/mock-invitation' },
      }) } as Response);
      await pending;
    });
    expect(screen.getByText('¡Roleplay creado correctamente!')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('allows a corrected retry after the server rejects creation', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ json: async () => ({ success: false, error: 'Rechazado por validación' }) })
      .mockResolvedValueOnce({
        json: async () => ({
          success: true, data: { bulk: false, inviteLink: '/roleplays/retry' },
        }),
      });
    vi.stubGlobal('fetch', request);
    render(<NewRoleplayForm
      interpreters={[{ id: 1, name: 'Intérprete de prueba' }]}
      candidates={[]}
      librarySource={template}
    />);
    fireEvent.change(screen.getByLabelText(/Destinatario/), { target: { value: '1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Asignar plantilla' }));
    });
    expect(screen.getByText('Rechazado por validación')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Asignar plantilla' }));
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getByText('¡Roleplay creado correctamente!')).toBeTruthy();
  });

  it('uses the external ZIP fallback and canonical SHA-256 validation without publishing', async () => {
    vi.mocked(extractStudioZip).mockRejectedValueOnce(new Error('ZIP nativo incompatible'));
    const extracted = [
      new File(['{}'], 'manifest.json', { type: 'application/json' }),
      new File(['ID3'], 'external-clip.mp3', { type: 'audio/mpeg' }),
    ];
    vi.mocked(extractExternalStudioZip).mockResolvedValueOnce(extracted);
    vi.mocked(prepareRoleplayManifestImport).mockResolvedValueOnce([{
      title: 'Intervención 1',
      baseAudioFile: extracted[1],
      durationLimitSec: 0,
      scriptPrompt: '',
      sha256: 'f'.repeat(64),
    }]);
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Importar roleplay preparado/i), {
        target: {
          files: [new File(['ZIP'], 'audio-studio.zip', { type: 'application/zip' })],
        },
      });
    });

    expect(extractStudioZip).toHaveBeenCalledTimes(1);
    expect(extractExternalStudioZip).toHaveBeenCalledTimes(1);
    expect(prepareRoleplayManifestImport).toHaveBeenCalledWith(extracted);
    expect(screen.getByText('Intervención 1')).toBeTruthy();
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing draft when both ZIP formats fail validation', async () => {
    vi.mocked(extractStudioZip).mockRejectedValueOnce(new Error('ZIP nativo incompatible'));
    vi.mocked(extractExternalStudioZip).mockRejectedValueOnce(new Error('ZIP externo inválido o inseguro'));
    render(<NewRoleplayForm interpreters={[]} candidates={[]} />);
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/Importar roleplay preparado/i), {
        target: {
          files: [new File(['BAD'], 'unknown.zip', { type: 'application/zip' })],
        },
      });
    });

    expect(screen.getByText(/ZIP externo inválido o inseguro/)).toBeTruthy();
    expect(screen.getAllByTestId('draft-scenario')).toHaveLength(1);
    expect(prepareRoleplayManifestImport).not.toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

});
