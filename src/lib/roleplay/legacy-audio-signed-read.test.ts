// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { inspectLegacyAudioViaSignedReads as inspect } from './legacy-audio-signed-read';
import { ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES } from './direct-upload-contract';

const origin = 'https://fixture.example.invalid';
const bytes = new TextEncoder().encode('synthetic-audio');
const scope = () => ({
  projectUrl: origin, sourceUrl: origin + '/storage/v1/object/public/roleplay-audio/base/source.mp3',
  destinationReference: 'private-base/123e4567-e89b-42d3-a456-426614174000/0.mp3',
  mime: 'audio/mpeg', sizeBytes: bytes.length,
});
const ready = () => ({ id: 'roleplay-audio-private', name: 'roleplay-audio-private', public: false,
  file_size_limit: ROLEPLAY_DIRECT_UPLOAD_MAX_FILE_BYTES,
  allowed_mime_types: ['audio/mpeg', 'audio/wav', 'audio/webm', 'audio/mp4'] });
type ObjectIdentity = Parameters<Parameters<typeof inspect>[1]['sign']>[0];
const signed = (object: ObjectIdentity) => origin + '/storage/v1/object/sign/' + object.bucket + '/' + object.path + '?token=synthetic-token';
function response(url: string, data = bytes, init?: ResponseInit) {
  const result = new Response(data.slice(), init ?? {
    headers: { 'content-type': 'audio/mpeg', 'content-length': String(data.length) },
  });
  Object.defineProperty(result, 'url', { value: url });
  return result;
}
function fixture() {
  const getBucket = vi.fn(async (_id: string, _signal: AbortSignal) => ({ data: ready(), error: null }));
  const sign = vi.fn(async (object: ObjectIdentity, _seconds: number, _signal: AbortSignal) =>
    ({ data: { signedUrl: signed(object) }, error: null }));
  const request = vi.fn<typeof fetch>(async (url) => response(String(url)));
  return { origin, getBucket, sign, request };
}

describe('isolated legacy signed read composition', () => {
  it('uses three fresh private bucket checks and exact signed GETs without credentials', async () => {
    const ports = fixture();
    expect((await inspect(scope(), ports)).status).toBe('MATCHED');
    expect(ports.getBucket).toHaveBeenCalledTimes(3);
    expect(ports.sign.mock.calls.map(([object, seconds]) => [object.bucket, seconds])).toEqual([
      ['roleplay-audio', 120], ['roleplay-audio-private', 120], ['roleplay-audio', 120],
    ]);
    for (const [url, init] of ports.request.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/fixture\.example\.invalid\/storage\/v1\/object\/sign\//);
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
        headers: { 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache' } });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
    expect(ports.request).toHaveBeenCalledTimes(3);
  });
  it('fails before signing when the private bucket is public or scope is invalid', async () => {
    const ports = fixture();
    ports.getBucket.mockResolvedValueOnce({ data: { ...ready(), public: true }, error: null });
    expect((await inspect(scope(), ports)).status).toBe('UNVERIFIED');
    expect(ports.sign).not.toHaveBeenCalled();
    expect(ports.request).not.toHaveBeenCalled();
    expect((await inspect({ ...scope(), projectUrl: 'https://foreign.invalid' }, ports)).status).toBe('UNVERIFIED');
    expect(ports.getBucket).toHaveBeenCalledOnce();
  });
  it('rejects wrong object, foreign origin, ambiguous query and transformed signed URL before fetch', async () => {
    for (const transform of [
      (url: string) => url.replace('fixture.example.invalid', 'other.invalid'),
      (url: string) => url.replace('source.mp3', 'other.mp3'),
      (url: string) => url + '&token=duplicate',
      (url: string) => url + '&download=true',
      (url: string) => url.replace('/object/sign/', '/render/image/sign/'),
      (url: string) => url.replace('/base/', '/base/../base/'),
      (url: string) => url + '#fragment',
    ]) {
      const ports = fixture();
      ports.sign.mockImplementationOnce(async object => ({ data: { signedUrl: transform(signed(object)) }, error: null }));
      expect(await inspect(scope(), ports)).toEqual({ status: 'UNVERIFIED', activationAuthorized: false });
      expect(ports.request).not.toHaveBeenCalled();
    }
  });
  it('rejects partial, encoded, incorrect MIME, incorrect size and mismatched response URL', async () => {
    const invalidResponses: ResponseInit[] = [
      { status: 206, headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-1/10' } },
      { headers: { 'content-type': 'audio/mpeg', 'content-encoding': 'gzip' } },
      { headers: { 'content-type': 'text/html' } },
      { headers: { 'content-type': 'audio/mpeg', 'content-length': '1' } },
    ];
    for (const init of invalidResponses) {
      const ports = fixture();
      ports.request.mockImplementationOnce(async url => response(String(url), bytes, init));
      expect((await inspect(scope(), ports)).status).toBe('UNVERIFIED');
      expect(ports.sign).toHaveBeenCalledOnce();
    }
    const ports = fixture();
    ports.request.mockImplementationOnce(async () => response(origin + '/wrong'));
    expect((await inspect(scope(), ports)).status).toBe('UNVERIFIED');
  });
  it('rechecks privacy and rejects same-size changed destination bytes', async () => {
    const changed = fixture();
    changed.request.mockImplementationOnce(async url => response(String(url)))
      .mockImplementationOnce(async url => response(String(url), new Uint8Array(bytes.length)));
    expect((await inspect(scope(), changed)).status).toBe('UNVERIFIED');
    expect(changed.request).toHaveBeenCalledTimes(2);
    const exposed = fixture();
    exposed.getBucket.mockResolvedValueOnce({ data: ready(), error: null })
      .mockResolvedValueOnce({ data: { ...ready(), public: true }, error: null });
    expect((await inspect(scope(), exposed)).status).toBe('UNVERIFIED');
    expect(exposed.request).toHaveBeenCalledOnce();
  });
  it('does not expose signer failures or read after cancellation', async () => {
    const ports = fixture();
    ports.sign.mockRejectedValueOnce(new Error('synthetic-secret'));
    expect(await inspect(scope(), ports)).toEqual({ status: 'UNVERIFIED', activationAuthorized: false });
    expect(ports.request).not.toHaveBeenCalled();
    const aborted = new AbortController();
    aborted.abort();
    const fresh = fixture();
    expect((await inspect(scope(), fresh, aborted.signal)).status).toBe('UNVERIFIED');
    expect(fresh.getBucket).not.toHaveBeenCalled();
  });
});
