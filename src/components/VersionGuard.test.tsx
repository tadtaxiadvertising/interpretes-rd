// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import VersionGuard from './VersionGuard';

const local = '12345678-1234-4123-8123-123456789abc';
const remote = 'abcdefab-abcd-4abc-9abc-abcdefabcdef';

function versionResponse(token?: string, status = 200) {
  return new Response(null, {
    status,
    headers: token ? { 'X-App-Build-Token': token } : {},
  });
}

describe('VersionGuard', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_APP_BUILD_TOKEN', local);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('detects an already stale App Router bundle on the first check without automatically reloading', async () => {
    const fetcher = vi.fn().mockResolvedValue(versionResponse(remote));
    vi.stubGlobal('fetch', fetcher);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<VersionGuard />);
    const button = await screen.findByRole('button', { name: 'Actualizar página' });
    expect(fetcher).toHaveBeenCalledWith('/api/version', expect.objectContaining({ method: 'GET', cache: 'no-store' }));
    expect(confirm).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeNull();
  });

  it('checks again when the tab becomes visible, comparing with the original bundle', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(versionResponse(local))
      .mockResolvedValueOnce(versionResponse(remote));
    vi.stubGlobal('fetch', fetcher);
    render(<VersionGuard />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    // Let the first check complete before simulating a return to the tab.
    await Promise.resolve();
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByRole('status');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 'not-a-build-token', local])('does not notify for absent, invalid or matching metadata (%s)', async (token) => {
    const fetcher = vi.fn().mockResolvedValue(versionResponse(token));
    vi.stubGlobal('fetch', fetcher);
    render(<VersionGuard />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not poll when the local build is unknown', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_BUILD_TOKEN', '');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    render(<VersionGuard />);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('aborts an in-flight check when unmounted', () => {
    const fetcher = vi.fn().mockReturnValue(new Promise(() => {}));
    vi.stubGlobal('fetch', fetcher);
    const { unmount } = render(<VersionGuard />);
    const signal = fetcher.mock.calls[0][1].signal as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
  });
});
