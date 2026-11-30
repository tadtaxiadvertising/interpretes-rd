// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrivateTranscriptionPanel from './PrivateTranscriptionPanel';

const sourceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const batchId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const srt = '1\n00:00:00,000 --> 00:00:01,000\nSí\n';
const audio = () => new File([new Uint8Array([1, 2, 3, 4])], 'synthetic.mp3', { type: 'audio/mpeg' });
const json = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function renderPanel({ disabled = false, onImport = vi.fn(async () => {}) } = {}) {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(<PrivateTranscriptionPanel
    audio={audio()} duration={12} disabled={disabled} getRevision={() => 7} onImport={onImport}
  />);
  fireEvent.click(screen.getByText('Transcripción privada · flujo completo'));
  return { fetchMock, onImport };
}

const readyBatch = {
  id: batchId, total: 1, completed: 1, pending: 0, waitingQuota: 0,
  processing: 0, reviewRequired: 0, canReconstruct: true,
};

function studioFetch(fetchMock: ReturnType<typeof vi.fn>, review: (init?: RequestInit) => unknown) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/admin/roleplays/studio/transcription/sources') {
      return json({ success: true, id: sourceId, status: 'READY' });
    }
    if (url.startsWith('/api/admin/roleplays/studio/transcription/status')) {
      return json({ success: true, sourceId, batches: [readyBatch] });
    }
    if (url.startsWith('/api/admin/roleplays/studio/transcription/result')) {
      return json({ success: true, sourceId, batchId, srt });
    }
    if (url === '/api/admin/roleplays/studio/transcription/review') return review(init);
    throw new Error(`unexpected request ${url}`);
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('private transcription panel', () => {
  it('requires explicit synthetic consent before any request', () => {
    const { fetchMock } = renderPanel();
    expect(screen.getByRole('button', { name: 'Registrar fuente privada' })).toHaveProperty('disabled', true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call the network when the administrator disabled the flow', () => {
    const { fetchMock } = renderPanel({ disabled: true });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Registrar fuente privada' })).toHaveProperty('disabled', true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('polls owner-bound status and imports the SRT only after full reconstruction', async () => {
    const { fetchMock, onImport } = renderPanel();
    fetchMock
      .mockResolvedValueOnce(json({ success: true, id: sourceId, status: 'READY' }))
      .mockResolvedValueOnce(json({ success: true, sourceId, batches: [{
        id: batchId, total: 2, completed: 2, pending: 0, waitingQuota: 0,
        processing: 0, reviewRequired: 0, canReconstruct: true,
      }] }))
      .mockResolvedValueOnce(json({ success: true, sourceId, batchId, srt }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/roleplays/studio/transcription/sources');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ 'x-transcription-consent': 'synthetic-only' });
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/admin/roleplays/studio/transcription/status?sourceId=${sourceId}`);
    expect(fetchMock.mock.calls[2][0]).toContain(`batchId=${batchId}`);
    const [imported, source, revision] = onImport.mock.calls[0] as [File, File, number];
    expect(await imported.text()).toBe(srt);
    expect(source.name).toBe('synthetic.mp3');
    expect(revision).toBe(7);
    expect(screen.getByText(/SRT listo/)).toBeTruthy();
  });

  it('stops before reading text when a fragment requires review', async () => {
    const { fetchMock, onImport } = renderPanel();
    fetchMock
      .mockResolvedValueOnce(json({ success: true, id: sourceId, status: 'READY' }))
      .mockResolvedValueOnce(json({ success: true, sourceId, batches: [{
        id: batchId, total: 2, completed: 1, pending: 0, waitingQuota: 0,
        processing: 0, reviewRequired: 1, canReconstruct: false,
      }] }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await waitFor(() => expect(screen.getByText(/requieren revisión editorial/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onImport).not.toHaveBeenCalled();
  });

  it('shows an explicit waiting-for-quota state without importing partial text', async () => {
    const { fetchMock, onImport } = renderPanel();
    fetchMock
      .mockResolvedValueOnce(json({ success: true, id: sourceId, status: 'READY' }))
      .mockResolvedValueOnce(json({ success: true, sourceId, batches: [{
        id: batchId, total: 2, completed: 1, pending: 0, waitingQuota: 1,
        processing: 0, reviewRequired: 0, canReconstruct: false,
      }] }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await waitFor(() => expect(screen.getByText(/Sin cuota disponible/)).toBeTruthy());
    expect(screen.getByText(/1 en espera de cuota/)).toBeTruthy();
    expect(onImport).not.toHaveBeenCalled();
  });

  it('stops without retrying when the upload is disabled by flags', async () => {
    const { fetchMock } = renderPanel();
    fetchMock.mockResolvedValueOnce(json({ error: 'Carga privada desactivada.' }, 503));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));
    await waitFor(() => expect(screen.getByText(/desactivada por el administrador/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not resume polling after a terminal status error', async () => {
    vi.useFakeTimers();
    const { fetchMock } = renderPanel();
    fetchMock
      .mockResolvedValueOnce(json({ success: true, id: sourceId, status: 'READY' }))
      .mockResolvedValueOnce(json({ error: 'disabled' }, 503));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Procesamiento desactivado/)).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('cancels an in-flight wait without importing a late result', async () => {
    vi.useFakeTimers();
    const { fetchMock, onImport } = renderPanel();
    let resolveStatus: (value: unknown) => void = () => {};
    const pendingStatus = new Promise<unknown>(resolve => { resolveStatus = resolve; });
    fetchMock
      .mockResolvedValueOnce(json({ success: true, id: sourceId, status: 'READY' }))
      .mockReturnValueOnce(pendingStatus);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar espera' }));
    resolveStatus(json({ success: true, sourceId, batches: [{
      id: batchId, total: 1, completed: 1, pending: 0, waitingQuota: 0,
      processing: 0, reviewRequired: 0, canReconstruct: true,
    }] }));

    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onImport).not.toHaveBeenCalled();
    expect(screen.getByText(/Espera cancelada/)).toBeTruthy();
  });

  it('reviews text only on demand and shows advisory suggestions', async () => {
    const { fetchMock, onImport } = renderPanel();
    studioFetch(fetchMock, init => {
      expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ sourceId, batchId });
      return json({
        success: true, sourceId, batchId, model: 'openai/gpt-oss-20b', reviewedChars: 2,
        suggestions: [{ excerpt: 'Sí', suggestion: 'Sí.', reason: 'Puntuación' }],
      });
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Puntuación/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Revisar texto (sugerencias)' }));
    await waitFor(() => expect(screen.getByText(/Sugerencias \(1\); revisión manual/)).toBeTruthy());
    expect(screen.getByText(/Puntuación/)).toBeTruthy();
    expect(screen.getByText(/Son orientativas y no se aplican automáticamente/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('reports a disabled text review without retrying or touching the SRT', async () => {
    const { fetchMock, onImport } = renderPanel();
    studioFetch(fetchMock, () => json({ error: 'Revisión de texto desactivada.' }, 503));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar fuente privada' }));

    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Revisar texto (sugerencias)' }));
    await waitFor(() => expect(screen.getByText(/Revisión de texto desactivada por el administrador/)).toBeTruthy());
    expect(screen.queryByText(/revisión manual/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(onImport).toHaveBeenCalledTimes(1);
  });
});
