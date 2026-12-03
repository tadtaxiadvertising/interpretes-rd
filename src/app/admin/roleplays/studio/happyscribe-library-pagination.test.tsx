// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RoleplayStudioPage from './page';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) =>
    <a href={href} {...props}>{children}</a>,
}));

const item = (id: string, name: string) => ({
  id, name, state: 'done', language: 'en', durationSeconds: 90,
  createdAt: null, folder: null,
});
const a = 'a'.repeat(32);
const b = 'b'.repeat(32);
const c = 'c'.repeat(32);
const page = (data: ReturnType<typeof item>[], hasMore: boolean) =>
  Response.json({ success: true, data, hasMore, mediaImportEnabled: false });

describe('HappyScribe library on-demand pagination', () => {
  beforeEach(() => {
    // Legacy-view coverage explicitly opts into the alternative layout.
    sessionStorage.setItem('studio-guided-view','full');
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });
  afterEach(() => {
    sessionStorage.removeItem('studio-guided-view');
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps a single catalog request in flight during repeated refresh clicks', async () => {
    let resolvePage!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { resolvePage = resolve; });
    const fetcher = vi.fn().mockReturnValue(pending);
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    const refresh = screen.getByRole('button', {name:'Actualizar biblioteca'});
    act(() => {
      fireEvent.click(refresh);
      fireEvent.click(refresh);
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect((fetcher.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(false);
    await act(async () => { resolvePage(page([item(a,'First')],false)); await pending; });
    expect((screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement).value).toBe(a);
  });

  it('cancels a stalled catalog request and ignores its late response while preserving selection', async () => {
    let resolveLate!: (value: Response) => void;
    const late = new Promise<Response>(resolve => { resolveLate = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(page([item(a,'First')],true))
      .mockReturnValueOnce(late).mockResolvedValueOnce(page([item(b,'Second')],false));
    vi.stubGlobal('fetch',fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Actualizar biblioteca'})); });
    fireEvent.click(screen.getByRole('button',{name:'Cargar más transcripciones (50)'}));
    fireEvent.click(screen.getByRole('button',{name:'Cancelar consulta'}));
    expect((fetcher.mock.calls[1][1] as RequestInit).signal?.aborted).toBe(true);
    expect((screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement).value).toBe(a);
    await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Cargar más transcripciones (50)'})); });
    await act(async () => { resolveLate(page([item(c,'Stale')],false)); await late; });
    const select = screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(['',a,b]);
    expect(select.value).toBe(a);
  });

  it('releases catalog loading after thirty seconds even when the provider ignores abort', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn().mockReturnValueOnce(new Promise<Response>(() => {}))
        .mockResolvedValueOnce(page([item(a,'First')],false));
      vi.stubGlobal('fetch',fetcher);
      const {unmount} = render(<RoleplayStudioPage />);
      fireEvent.click(screen.getByRole('button',{name:'Actualizar biblioteca'}));
      await act(async () => { vi.advanceTimersByTime(30000); });
      expect((fetcher.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
      expect(screen.getByText(/consulta de HappyScribe tardó demasiado/)).toBeTruthy();
      await act(async () => { fireEvent.click(screen.getByRole('button',{name:'Actualizar biblioteca'})); });
      expect((screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement).value).toBe(a);
      unmount();
    } finally { vi.useRealTimers(); }
  });

  it('fetches additional pages only on click, deduplicates, and preserves selection', async () => {
    const fetcher = vi.fn((_url: string, _init?: RequestInit) => {
      if (_url.endsWith('?page=0')) return Promise.resolve(page([item(a, 'First')], true));
      if (_url.endsWith('?page=1')) {
        return Promise.resolve(page([item(a, 'First duplicate'), item(b, 'Second')], false));
      }
      throw new Error('Unexpected provider call');
    });
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    expect(fetcher).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement).value).toBe(a);
    expect(screen.getByRole('button', { name: 'Cargar más transcripciones (50)' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cargar más transcripciones (50)' }));
    });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/happyscribe/transcriptions?page=0',
      '/api/admin/happyscribe/transcriptions?page=1',
    ]);
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
    const choices = screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement;
    expect(choices.value).toBe(a);
    expect(Array.from(choices.options).map(option => option.value)).toEqual(['', a, b]);
    expect(screen.getByText(/2 transcripciones cargadas/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cargar más transcripciones (50)' })).toBeNull();
  });

  it('filters loaded metadata without requests and pins the current selection across result pages', async () => {
    const rows = Array.from({length: 25}, (_,i) => ({
      ...item(i.toString(16).padStart(32,'0'), i===24 ? 'Evaluación médica' : 'Consulta '+i),
      folder: i===24 ? 'Clínica' : 'General',
      language: i===24 ? 'es' : 'en',
    }));
    const fetcher = vi.fn().mockResolvedValueOnce(page(rows,true));
    vi.stubGlobal('fetch',fetcher);
    render(<RoleplayStudioPage />);
    await act(async()=>{fireEvent.click(screen.getByText('Actualizar biblioteca'));});
    const select=screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement;
    expect(select.options).toHaveLength(21);
    fireEvent.click(screen.getByRole('button',{name:'Resultados siguientes'}));
    expect(select.options).toHaveLength(7);
    expect(select.value).toBe(rows[0].id);
    fireEvent.change(screen.getByLabelText('Buscar transcripciones'),{target:{value:'evaluacion clinica'}});
    expect(select.options).toHaveLength(3);
    expect(select.value).toBe(rows[0].id);
    fireEvent.change(select,{target:{value:rows[24].id}});
    expect(select.value).toBe(rows[24].id);
    expect(screen.getByText(/1 coincidencias/)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('requires renewal for expired import proof without requesting a media export',async()=>{
    const expired={...item(a,'Expired recording'),state:'automatic_done',importProof:String(Date.now()-1000)+'.'+'a'.repeat(64)};
    const fetcher=vi.fn().mockResolvedValueOnce(Response.json({success:true,data:[expired],hasMore:false,mediaImportEnabled:true}));
    vi.stubGlobal('fetch',fetcher);
    render(<RoleplayStudioPage />);
    await act(async()=>{fireEvent.click(screen.getByText('Actualizar biblioteca'));});
    fireEvent.click(screen.getByRole('button',{name:'Importar audio original'}));
    expect(screen.getByText(/autorización de esta transcripción caducó/)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('renews only the selected source page without losing loaded pages or replacing a missing item',async()=>{
    const fetcher=vi.fn()
      .mockResolvedValueOnce(page([item(a,'First')],true))
      .mockResolvedValueOnce(page([item(b,'Second')],false))
      .mockResolvedValueOnce(page([{...item(b,'Updated second'),importProof:'1800000000000.'+'a'.repeat(64)}],false))
      .mockResolvedValueOnce(page([item(c,'Different item')],false));
    vi.stubGlobal('fetch',fetcher);
    render(<RoleplayStudioPage />);
    await act(async()=>{fireEvent.click(screen.getByText('Actualizar biblioteca'));});
    await act(async()=>{fireEvent.click(screen.getByText('Cargar más transcripciones (50)'));});
    const select=screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement;
    fireEvent.change(select,{target:{value:b}});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Renovar selección'}));});
    expect(select.value).toBe(b);
    expect(Array.from(select.options).map(o=>o.value)).toEqual(['',a,b]);
    expect(fetcher.mock.calls[2][0]).toBe('/api/admin/happyscribe/transcriptions?page=1');
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'Renovar selección'}));});
    expect(select.value).toBe('');
    expect(Array.from(select.options).map(o=>o.value)).toEqual(['',a]);
    expect(screen.getByText(/ya no aparece en su página original/)).toBeTruthy();
    expect(fetcher.mock.calls.every(([,init])=>init?.method!=='POST')).toBe(true);
  });

  it('keeps local search on additional pages and renewal, but clears filters after full refresh', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(page([item(a, 'Consulta inicial')], true))
      .mockResolvedValueOnce(page([item(b, 'Evaluación médica')], false))
      .mockResolvedValueOnce(page([item(b, 'Evaluación médica actualizada')], false))
      .mockResolvedValueOnce(page([item(c, 'Nueva biblioteca')], false));
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => { fireEvent.click(screen.getByText('Actualizar biblioteca')); });
    const query = () => screen.getByLabelText('Buscar transcripciones') as HTMLInputElement;
    fireEvent.change(query(), {target:{value:'evaluacion'}});
    await act(async () => { fireEvent.click(screen.getByText('Cargar más transcripciones (50)')); });
    expect(query().value).toBe('evaluacion');
    fireEvent.change(screen.getByLabelText('Transcripción de HappyScribe'),{target:{value:b}});
    await act(async () => { fireEvent.click(screen.getByText('Renovar selección')); });
    expect(query().value).toBe('evaluacion');
    await act(async () => { fireEvent.click(screen.getByText('Actualizar biblioteca')); });
    expect(query().value).toBe('');
    expect((screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement).value).toBe(c);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('refreshes only on demand, resets pages and replaces stale library items', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(page([item(a, 'First')], true))
      .mockResolvedValueOnce(page([item(b, 'Second')], false))
      .mockResolvedValueOnce(page([item(c, 'New library')], false));
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => { fireEvent.click(screen.getByText('Actualizar biblioteca')); });
    await act(async () => { fireEvent.click(screen.getByText('Cargar más transcripciones (50)')); });
    fireEvent.change(screen.getByLabelText('Transcripción de HappyScribe'), { target: { value: b } });

    await act(async () => { fireEvent.click(screen.getByText('Actualizar biblioteca')); });
    const select = screen.getByLabelText('Transcripción de HappyScribe') as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(['', c]);
    expect(select.value).toBe(c);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/admin/happyscribe/transcriptions?page=0',
      '/api/admin/happyscribe/transcriptions?page=1',
      '/api/admin/happyscribe/transcriptions?page=0',
    ]);
    expect(screen.queryByText('Cargar más transcripciones (50)')).toBeNull();
  });

  it('offers a settings recovery link only for a classified configuration 503', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({
        error: 'Configuración de HappyScribe no disponible.',
        code: 'HAPPYSCRIBE_CONFIGURATION_UNAVAILABLE',
      }, { status: 503 }))
      .mockResolvedValueOnce(page([item(a, 'Recovered')], false));
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    const recovery = screen.getByRole('link', { name: 'Revisar configuración de Audio Studio' });
    expect(recovery.getAttribute('href')).toBe('/admin/roleplays/settings');
    expect(screen.getByText(/recupera la clave original de Easypanel/)).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    expect(screen.queryByRole('link', { name: 'Revisar configuración de Audio Studio' })).toBeNull();
    expect(screen.getByLabelText('Transcripción de HappyScribe')).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('clears stale provider selections if a refresh reports missing server configuration', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({
        success: true, data: [item(a, 'Previously available')],
        hasMore: true, mediaImportEnabled: true,
      }))
      .mockResolvedValueOnce(Response.json({
        error: 'La configuración no está disponible.',
        code: 'HAPPYSCRIBE_CONFIGURATION_UNAVAILABLE',
      }, { status: 503 }));
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    expect(screen.getByLabelText('Transcripción de HappyScribe')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    expect(screen.queryByLabelText('Transcripción de HappyScribe')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cargar más transcripciones (50)' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Revisar configuración de Audio Studio' })).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('does not mistake a provider rate limit for a missing encryption key', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({ error: 'HappyScribe limitó temporalmente las consultas.' }, { status: 503 }),
    );
    vi.stubGlobal('fetch', fetcher);
    render(<RoleplayStudioPage />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actualizar biblioteca' }));
    });
    expect(screen.queryByRole('link', { name: 'Revisar configuración de Audio Studio' })).toBeNull();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('aborts in-flight library page requests on unmount without downloading media', async () => {
    let listSignal: AbortSignal | undefined;
    let resolvePage!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { resolvePage = resolve; });
    const fetcher = vi.fn((_url: string, init?: RequestInit) => {
      if (_url.endsWith('?page=0')) return Promise.resolve(page([item(a, 'First')], true));
      listSignal = init?.signal as AbortSignal;
      return pending;
    });
    vi.stubGlobal('fetch', fetcher);
    const { unmount } = render(<RoleplayStudioPage />);
    await act(async () => { fireEvent.click(screen.getByText('Actualizar biblioteca')); });
    fireEvent.click(screen.getByText('Cargar más transcripciones (50)'));
    expect(listSignal).toBeDefined();
    expect(listSignal?.aborted).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    unmount();
    expect(listSignal?.aborted).toBe(true);
    await act(async () => { resolvePage(page([item(b, 'Late')], false)); await pending; });
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  });
});
