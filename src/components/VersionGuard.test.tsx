// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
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
    expect(fetcher).toHaveBeenCalledWith('/api/version', expect.objectContaining({ method: 'GET', cache: 'no-store', credentials: 'omit' }));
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

  it.each(['error', 'unhandledrejection', 'focus', 'pageshow'] as const)('checks immediately on %s without retrying or reloading', async (eventType) => {
    const fetcher = vi.fn().mockResolvedValueOnce(versionResponse(local)).mockResolvedValueOnce(versionResponse(remote));
    vi.stubGlobal('fetch', fetcher);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => { render(<VersionGuard />); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const error = new Error('Failed to find Server Action "example".');
    error.name = 'UnrecognizedActionError';
    const event = eventType === 'error' ? new ErrorEvent('error', { error, cancelable: true }) : new Event(eventType, { cancelable: true });
    if (eventType === 'unhandledrejection') Object.defineProperty(event, 'reason', { value: error });
    await act(async () => { window.dispatchEvent(event); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(event.defaultPrevented).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.every(([url]) => url === '/api/version')).toBe(true);
  });

  it('coalesces action failures during an in-flight check into one fresh version read', async () => {
    let finishFirst!: (response: Response) => void;
    const first = new Promise<Response>(resolve => { finishFirst = resolve; });
    const fetcher = vi.fn().mockReturnValueOnce(first).mockResolvedValue(versionResponse(remote));
    vi.stubGlobal('fetch', fetcher);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<VersionGuard />);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const error = new Error('Failed to find Server Action "example".');
    await act(async () => {
      window.dispatchEvent(new ErrorEvent('error', { error }));
      const rejection = new Event('unhandledrejection');
      Object.defineProperty(rejection, 'reason', { value: error });
      window.dispatchEvent(rejection);
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => { finishFirst(versionResponse(local)); });
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url, init]) =>
      url === '/api/version' && init.method === 'GET' && init.credentials === 'omit')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('does not start a queued action check after unmounting', async () => {
    let finishFirst!: (response: Response) => void;
    const fetcher = vi.fn().mockReturnValue(new Promise<Response>(resolve => { finishFirst = resolve; }));
    vi.stubGlobal('fetch', fetcher);
    const { unmount } = render(<VersionGuard />);
    await act(async () => {
      window.dispatchEvent(new ErrorEvent('error', { error: new Error('Failed to find Server Action "example".') }));
    });
    unmount();
    await act(async () => { finishFirst(versionResponse(local)); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('ignores unrelated errors and requires a different valid build token even on action errors', async () => {
    const fetcher = vi.fn().mockResolvedValue(versionResponse(local));
    vi.stubGlobal('fetch', fetcher);
    const addListener = vi.spyOn(window, 'addEventListener');
    const removeListener = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<VersionGuard />);
    await act(async () => {});
    fireEvent(window, new ErrorEvent('error', { error: new Error('Network error') }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new ErrorEvent('error', { error: new Error('Failed to find Server Action "example".') }));
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('status')).toBeNull();
    const errorListener = addListener.mock.calls.find(([type]) => type === 'error')?.[1];
    const rejectionListener = addListener.mock.calls.find(([type]) => type === 'unhandledrejection')?.[1];
    expect(errorListener).toBeTypeOf('function');
    expect(rejectionListener).toBeTypeOf('function');
    unmount();
    // Verify exact listener removal instead of dispatching an intentionally
    // unhandled ErrorEvent, which Vitest reports as an uncaught exception.
    expect(removeListener).toHaveBeenCalledWith('error', errorListener);
    expect(removeListener).toHaveBeenCalledWith('unhandledrejection', rejectionListener);
    window.dispatchEvent(new Event('focus'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('honors an editor veto only after the user approves updating', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(versionResponse(remote)));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const veto = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener('app:before-version-reload', veto);
    try {
      render(<VersionGuard />);
      const button = await screen.findByRole('button', { name: 'Actualizar página' });
      fireEvent.click(button);
      expect(veto).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(veto).toHaveBeenCalledOnce();
      expect(screen.getByText(/Actualización aplazada/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Actualizar página' })).toBeTruthy();
    } finally {
      window.removeEventListener('app:before-version-reload', veto);
    }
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
