import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="theme-workspace mx-auto flex min-h-[65dvh] max-w-2xl flex-col items-center justify-center gap-5 px-6 text-center text-[var(--foreground)]">
      <p className="text-sm font-semibold uppercase tracking-widest text-[var(--text-secondary)]">Error 404</p>
      <h1 className="text-3xl font-bold">Página no encontrada</h1>
      <p className="text-[var(--text-secondary)]">
        La página que buscas no existe o ya no está disponible. Puedes volver al inicio o abrir el panel.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Link href="/" className="theme-action-primary rounded-xl px-5 py-3 font-semibold">Volver al inicio</Link>
        <Link href="/dashboard" className="theme-action-secondary rounded-xl px-5 py-3 font-semibold">Ir al panel</Link>
      </div>
    </main>
  );
}
