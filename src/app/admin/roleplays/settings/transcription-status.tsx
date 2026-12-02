import type { TranscriptionAdminStatus } from '@/lib/transcription/admin-status';

export default function TranscriptionStatus({status}: {status:TranscriptionAdminStatus}) {
  const checks = [
    ['Clave API presente',status.credentialPresent],
    ['Plan gratuito confirmado por el administrador',status.freeTierConfirmed],
    ['Procesamiento externo de audio autorizado',status.audioApproved],
    ['Cuotas internas configuradas',status.quotasConfigured],
    ['Prioridad y modelo válidos',status.priorityValid && status.audioModel !== null],
    ['Origen del sitio configurado',status.originConfigured],
  ] as const;
  const budgets = [
    ['Audio por hora',status.limits.secondsPerHour,'s'],
    ['Audio por día',status.limits.secondsPerDay,'s'],
    ['Solicitudes por minuto',status.limits.requestsPerMinute,''],
    ['Solicitudes por día',status.limits.requestsPerDay,''],
  ] as const;
  return <section aria-labelledby="groq-settings-title" className="space-y-4 rounded-xl border border-[var(--border)] bg-[var(--theme-surface-muted)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 id="groq-settings-title" className="text-lg font-semibold text-[var(--foreground)]">Groq · Proveedores de IA</h2>
        <p className="text-sm text-[var(--text-secondary)]">Configuración local, sin consumo de API.</p></div>
      <span className="rounded-full border border-[var(--border)] px-3 py-1 text-xs font-medium">{!status.enabled ? 'Desactivado' : status.configurationReady ? 'Configurado, sin prueba real' : 'Configuración incompleta'}</span>
    </div>
    <dl className="grid grid-cols-2 gap-2 text-sm">
      <div><dt className="text-[var(--text-secondary)]">Modelo de audio</dt><dd className="break-words font-medium">{status.audioModel ?? 'No válido'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Modelo de texto</dt><dd className="break-words font-medium">{status.textModel ?? 'No válido'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Piloto Studio</dt><dd>{status.pilotEnabled ? 'Habilitado por configuración' : 'Desactivado'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Worker / revisión IA</dt><dd>{status.workerEnabled ? 'Worker habilitado' : 'Worker desactivado'} · {status.textEnabled && status.textApproved ? 'Texto autorizado por configuración' : 'Texto no habilitado o no autorizado'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Origen de credencial</dt><dd>{status.credentialSource === 'vault' ? 'Bóveda cifrada' : status.credentialSource === 'environment' ? 'Entorno del servidor' : 'No válido'}</dd></div>
      <div><dt className="text-[var(--text-secondary)]">Monitor de presupuesto</dt><dd>{status.usageMonitorEnabled ? 'Habilitado' : 'Desactivado'}</dd></div>
    </dl>
    <details open={!status.configurationReady} className="rounded-lg border border-[var(--border)] p-3">
      <summary className="cursor-pointer text-sm font-semibold">Requisitos de configuración</summary>
      <ul className="mt-2 space-y-1 text-sm">{checks.map(([label,ok])=><li key={label}><span aria-hidden="true">{ok?'✓':'○'} </span>{label}: {ok?'Listo':'Pendiente'}</li>)}</ul>
    </details>
    <div><h3 className="text-sm font-semibold">Presupuesto interno de audio</h3>
      <dl className="mt-2 grid grid-cols-2 gap-2">{budgets.map(([label,value,unit])=><div key={label} className="rounded-lg border border-[var(--border)] p-2"><dt className="text-xs text-[var(--text-secondary)]">{label}</dt><dd className="font-semibold">{value===null?'Sin configurar':value.toLocaleString('es-DO')+(unit?' '+unit:'')}</dd></div>)}</dl>
      <p className="mt-2 text-xs text-[var(--text-secondary)]">No representa el saldo real del proveedor. Aún deben verificarse la base de datos, las credenciales y las cuotas de la organización.</p>
    </div>
    <div className="flex flex-wrap gap-3 text-sm">
      <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer" className="text-[var(--theme-link)] underline">Crear clave API</a>
      <a href="https://console.groq.com/settings/limits" target="_blank" rel="noreferrer" className="text-[var(--theme-link)] underline">Consultar cuotas</a>
      <a href="https://console.groq.com/settings/data-controls" target="_blank" rel="noreferrer" className="text-[var(--theme-link)] underline">Privacidad</a>
    </div>
    <p className="text-xs text-[var(--text-secondary)]">Por ahora configura los secretos en el entorno privado del servidor. Esta pantalla no almacena ni muestra claves API, y no activa proveedores.</p>
  </section>;
}
