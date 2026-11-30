'use client';

import { useEffect, useState } from 'react';

const BUILD_TOKEN_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const CHECK_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

// Match framework failures only, never display or log the original error.
function isUnknownServerAction(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'UnrecognizedActionError' ||
    /^(?:Failed to find Server Action\b|Server Action\s+.+\s+was not found on the server\b)/i.test(error.message);
}

export default function VersionGuard() {
  // Compare against the bundle actually running in this tab, not the first
  // server response or another tab's localStorage. App Router has no reliable
  // __NEXT_DATA__.buildId. Missing metadata (e.g. dev) must fail quietly.
  const buildToken = process.env.NEXT_PUBLIC_APP_BUILD_TOKEN;
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updateBlocked, setUpdateBlocked] = useState(false);

  useEffect(() => {
    if (!buildToken || !BUILD_TOKEN_PATTERN.test(buildToken)) return;

    let disposed = false;
    let pending: AbortController | undefined;
    const check = async () => {
      if (disposed || pending || document.visibilityState !== 'visible') return;
      const controller = new AbortController();
      pending = controller;
      const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch('/api/version', {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok || disposed || controller.signal.aborted) return;
        const current = response.headers.get('X-App-Build-Token');
        if (current && BUILD_TOKEN_PATTERN.test(current) && current !== buildToken) {
          setUpdateAvailable(true);
        }
      } catch {
        // Offline, aborted or unavailable: never interpret as a release.
      } finally {
        window.clearTimeout(timeout);
        if (pending === controller) pending = undefined;
      }
    };

    void check();
    const onVisibility = () => { void check(); };
    // A stale tab may invoke an action before the next polling interval.
    // Verify the build token, without retrying the action or swallowing errors.
    const onActionError = (event: ErrorEvent) => {
      if (isUnknownServerAction(event.error)) void check();
    };
    const onActionRejection = (event: PromiseRejectionEvent) => {
      if (isUnknownServerAction(event.reason)) void check();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    window.addEventListener('error', onActionError);
    window.addEventListener('unhandledrejection', onActionRejection);
    const interval = window.setInterval(onVisibility, CHECK_INTERVAL_MS);
    return () => {
      disposed = true;
      pending?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onVisibility);
      window.removeEventListener('pageshow', onVisibility);
      window.removeEventListener('error', onActionError);
      window.removeEventListener('unhandledrejection', onActionRejection);
    };
  }, [buildToken]);

  if (!updateAvailable) return null;

  return (
    <aside
      role="status"
      className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm"
      style={{ background: 'var(--theme-panel)', color: 'var(--foreground)', borderColor: 'var(--theme-control-border)' }}
    >
      <div>
        <strong>Nueva versión disponible.</strong>{' '}
        Guarda los cambios y termina las grabaciones en curso antes de actualizar.
      </div>
      <button
        type="button"
        className="rounded-md border px-3 py-2 font-semibold"
        style={{ borderColor: 'var(--theme-control-border)' }}
        onClick={() => {
          if (!window.confirm('¿Has guardado tu trabajo y terminado las grabaciones? Actualizar puede descartar cambios pendientes.')) return;
          // Give mounted editors a synchronous veto after explicit approval.
          // Never reload after a failed backup or while an operation is active.
          if (!window.dispatchEvent(new Event('app:before-version-reload', { cancelable: true }))) {
            setUpdateBlocked(true);
            return;
          }
          setUpdateBlocked(false);
          window.location.reload();
        }}
      >
        Actualizar página
      </button>
      {updateBlocked && (
        <p className="w-full text-xs text-[var(--theme-warning)]">Actualización aplazada. Termina las operaciones en curso y revisa el guardado de tu trabajo antes de volver a intentar.</p>
      )}
    </aside>
  );
}
