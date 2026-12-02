// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import GroqTranscriptionPilot from './GroqTranscriptionPilot';

const audio = () => new File([new Uint8Array([1, 2, 3, 4])], 'synthetic.mp3', { type: 'audio/mpeg' });
const srt = '1\n00:00:00,000 --> 00:00:01,000\nHola\n';
const json = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function renderPilot({ disabled = false, onImport = vi.fn(async () => {}) } = {}) {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <GroqTranscriptionPilot
      audio={audio()}
      duration={12}
      disabled={disabled}
      getRevision={() => 3}
      onImport={onImport}
    />,
  );
  return { fetchMock, onImport };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('GroqTranscriptionPilot', () => {
  it('checks configuration details and displays provider, model, source, and limits', async () => {
    const { fetchMock } = renderPilot();
    fetchMock.mockResolvedValueOnce(json({
      success: true,
      configurationReady: true,
      providerVerified: false,
      provider: 'groq',
      model: 'whisper-large-v3-turbo',
      credentialSource: 'vault',
      limits: { secondsPerHour: 6480, secondsPerDay: 25920, requestsPerMinute: 18, requestsPerDay: 1800 },
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Comprobar configuración' }));

    await waitFor(() => expect(screen.getByText(/Configuración del servidor válida/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/roleplays/studio/transcription?details=1',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
    expect(screen.getByText(/groq · whisper-large-v3-turbo/)).toBeTruthy();
    expect(screen.getByText('Bóveda cifrada')).toBeTruthy();
    expect(screen.getByText(/6480 s\/h · 25920 s\/día · 18 req\/min · 1800 req\/día/)).toBeTruthy();
  });

  it('generates and imports SRT after explicit synthetic consent', async () => {
    const { fetchMock, onImport } = renderPilot();
    fetchMock.mockResolvedValueOnce(json({
      success: true,
      provider: 'groq',
      durationSeconds: 12,
      text: 'Hola',
      srt,
    }));

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Generar SRT con Groq' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar e importar SRT' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Revisar e importar SRT' }));

    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
    const [imported, , revision] = onImport.mock.calls[0] as [File, File, number];
    expect(await imported.text()).toBe(srt);
    expect(revision).toBe(3);
  });

  it('shows actionable error messages for empty transcripts, auth failures, and network errors', async () => {
    const { fetchMock } = renderPilot();
    fetchMock
      .mockResolvedValueOnce(json({ error: 'empty', code: 'TRANSCRIPTION_EMPTY' }, 422))
      .mockResolvedValueOnce(json({ error: 'auth', code: 'TRANSCRIPTION_PROVIDER_AUTH' }, 502))
      .mockResolvedValueOnce(json({ error: 'net', code: 'TRANSCRIPTION_NETWORK_ERROR' }, 502));

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Generar SRT con Groq' }));
    await waitFor(() => expect(screen.getByText(/No se detectó habla utilizable/)).toBeTruthy());

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Generar SRT con Groq' }));
    await waitFor(() => expect(screen.getByText(/Groq rechazó las credenciales/)).toBeTruthy());

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Generar SRT con Groq' }));
    await waitFor(() => expect(screen.getByText(/Error de conexión con Groq/)).toBeTruthy());
  });
});
