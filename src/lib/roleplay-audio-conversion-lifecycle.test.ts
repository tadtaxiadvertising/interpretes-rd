// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import ffmpegPath from 'ffmpeg-static';

const m = vi.hoisted(() => ({
  root: '',
  download: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
  from: vi.fn(),
  createClient: vi.fn(),
}));

// No provider network, production credentials, or real recordings are used.
vi.mock('@supabase/supabase-js', () => ({ createClient: m.createClient }));
vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('os')>();
  return { ...actual, tmpdir: () => m.root || actual.tmpdir() };
});

import { convertAndStoreMp3 } from './roleplay-audio-conversion';

const source = 'synthetic/scenario/response.webm';
let root = '';
let webm: Buffer;

function syntheticWebm(): Buffer {
  if (!ffmpegPath) throw new Error('FFmpeg binary required for lifecycle rehearsal');
  const result = spawnSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:sample_rate=48000:duration=0.3',
    '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
  ], { timeout: 10000, maxBuffer: 1024 * 1024 });
  expect(result.status).toBe(0);
  expect(result.stdout.length).toBeGreaterThan(0);
  return result.stdout;
}

function assertMp3(bytes: Buffer) {
  if (!ffmpegPath) throw new Error('FFmpeg binary required for lifecycle rehearsal');
  const result = spawnSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0', '-f', 'null', '-',
  ], { input: bytes, timeout: 10000 });
  expect(result.status).toBe(0);
  expect(bytes.length).toBeGreaterThan(0);
}

describe('synthetic real FFmpeg conversion with isolated storage boundary', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    const os = await vi.importActual<typeof import('os')>('os');
    root = await mkdtemp(join(os.tmpdir(), 'ci-roleplay-audio-'));
    m.root = root;
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://storage.example.invalid');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-only');
    webm = syntheticWebm();
    m.download.mockResolvedValue({ data: new Blob([new Uint8Array(webm)]), error: null });
    m.upload.mockResolvedValue({ error: null });
    m.from.mockReturnValue({ download: m.download, upload: m.upload, remove: m.remove });
    m.createClient.mockReturnValue({ storage: { from: m.from } });
  });
  afterEach(async () => {
    try {
      expect(m.remove).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
    } finally {
      m.root = '';
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  });

  it('uses private temporary files and uploads independently playable MP3s without overwrite', async () => {
    m.upload.mockImplementation(async (_path: string, bytes: Buffer) => {
      assertMp3(bytes);
      const dirs = await readdir(root);
      expect(dirs).toHaveLength(1);
      const directory = join(root, dirs[0]);
      if (process.platform !== 'win32') {
        expect((await stat(directory)).mode & 0o077).toBe(0);
        expect((await stat(join(directory, 'input.webm'))).mode & 0o077).toBe(0);
      }
      return { error: null };
    });
    const first = await convertAndStoreMp3('ci-session', 'ci-scenario', source);
    const second = await convertAndStoreMp3('ci-session', 'ci-scenario', source);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^synthetic\/scenario\/response\.[a-f0-9-]+\.mp3$/);
    expect(m.download).toHaveBeenCalledTimes(2);
    expect(m.upload).toHaveBeenCalledTimes(2);
    for (const [index, path] of [first, second].entries()) {
      expect(m.upload.mock.calls[index][0]).toBe(path);
      expect(m.upload.mock.calls[index][2]).toEqual({ contentType: 'audio/mpeg', upsert: false });
    }
  }, 30000);

  it('does not upload when the download fails', async () => {
    m.download.mockResolvedValueOnce({ data: null, error: { message: 'synthetic-private-error' } });
    await expect(convertAndStoreMp3('ci-session', 'ci-scenario', source))
      .rejects.toThrow('Failed to download source audio: StorageError');
    expect(m.upload).not.toHaveBeenCalled();
  });

  it.each([0, 15 * 1024 * 1024 + 1])('rejects invalid source size %i before conversion', async size => {
    const arrayBuffer = vi.fn();
    m.download.mockResolvedValueOnce({ data: { size, arrayBuffer }, error: null });
    await expect(convertAndStoreMp3('ci-session', 'ci-scenario', source))
      .rejects.toThrow('Source audio is empty or exceeds the 15 MB processing limit');
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(m.upload).not.toHaveBeenCalled();
  });

  it('rejects a reported upload failure without deleting any remote object', async () => {
    m.upload.mockResolvedValueOnce({ error: { message: 'synthetic-private-error' } });
    await expect(convertAndStoreMp3('ci-session', 'ci-scenario', source))
      .rejects.toThrow('Failed to upload MP3: StorageError');
    expect(m.upload).toHaveBeenCalledOnce();
  }, 30000);

  it('does not publish malformed input', async () => {
    m.download.mockResolvedValueOnce({ data: new Blob(['not-a-webm-file']), error: null });
    await expect(convertAndStoreMp3('ci-session', 'ci-scenario', source))
      .rejects.toThrow(/FFmpeg exited with code/);
    expect(m.upload).not.toHaveBeenCalled();
  }, 30000);

  it('preserves potentially committed objects after a lost upload acknowledgement', async () => {
    const objects = new Map<string, Buffer>([[source, Buffer.from(webm)]]);
    m.upload.mockImplementationOnce(async (path: string, bytes: Buffer) => {
      objects.set(path, Buffer.from(bytes));
      // Storage may have committed even when its acknowledgement is lost.
      throw new Error('synthetic lost acknowledgement');
    }).mockImplementationOnce(async (path: string, bytes: Buffer) => {
      expect(objects.has(path)).toBe(false);
      objects.set(path, Buffer.from(bytes));
      return { error: null };
    });
    await expect(convertAndStoreMp3('ci-session', 'ci-scenario', source))
      .rejects.toThrow('synthetic lost acknowledgement');
    const uncertain = m.upload.mock.calls[0][0] as string;
    const published = await convertAndStoreMp3('ci-session', 'ci-scenario', source);
    expect(published).not.toBe(uncertain);
    expect(objects.size).toBe(3);
    expect(objects.get(source)).toEqual(webm);
    assertMp3(objects.get(uncertain)!);
    assertMp3(objects.get(published)!);
    expect(m.remove).not.toHaveBeenCalled();
  }, 30000);
});
