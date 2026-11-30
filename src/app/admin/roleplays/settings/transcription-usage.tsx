import type { TranscriptionUsage } from '@/lib/transcription/usage-monitor';

function format(value:number,unit:'seconds'|'tokens'|'requests'){
  if(unit==='seconds')return Math.floor(value/60).toLocaleString('es-DO')+' min '+(value%60)+' s';
  return value.toLocaleString('es-DO')+(unit==='tokens'?' tokens':' solicitudes');
}
function LedgerView({title,ledger}:{title:string;ledger:TranscriptionUsage['audio']}){
  return <section className="space-y-3 rounded-lg border border-[var(--border)] p-3">
    <h3 className="font-semibold text-[var(--foreground)]">{title}</h3>
    {ledger.status==='disabled'?<p className="text-sm text-[var(--text-secondary)]">Monitor desactivado.</p>:
      ledger.status==='unavailable'?<p role="status" className="text-sm text-[var(--text-secondary)]">Registro no disponible. No se puede confirmar el presupuesto restante.</p>:
      <>
        <dl className="space-y-3">
          {ledger.metrics.map(metric=>{
            const remaining=metric.limit===null?null:Math.max(0,metric.limit-metric.reserved);
            const percentage=metric.limit===null?null:Math.round(100*metric.reserved/metric.limit);
            return <div key={metric.label} className="space-y-1">
              <dt className="text-sm font-medium">{metric.label}</dt>
              <dd className="space-y-1">
                <p className="text-sm">{format(metric.reserved,metric.unit)} reservados {metric.limit===null?'· Límite sin configurar':' / '+format(metric.limit,metric.unit)}</p>
                {percentage!==null&&metric.limit!==null&&<progress aria-label={title+' · '+metric.label} className="block h-2 w-full" max={metric.limit} value={Math.min(metric.reserved,metric.limit)}/>}
                <p className="text-xs text-[var(--text-secondary)]">{remaining===null?'Disponible: no confirmado':remaining===0?'Presupuesto local agotado':'Restante estimado: '+format(remaining,metric.unit)}{percentage!==null?' · '+percentage+' % reservado':''}</p>
              </dd>
            </div>;
          })}
        </dl>
        <p className="text-xs text-[var(--text-secondary)]">Consulta: <time dateTime={ledger.asOf}>{new Date(ledger.asOf).toLocaleString('es-DO',{timeZone:'America/Santo_Domingo'})}</time> (hora RD)</p>
      </>}
  </section>;
}
export default function TranscriptionUsagePanel({usage}:{usage:TranscriptionUsage}){
  return <section aria-labelledby="transcription-usage-heading" className="space-y-3 rounded-xl border border-[var(--border)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="transcription-usage-heading" className="text-lg font-semibold">Monitor de presupuesto de IA</h2>
      <form action="/admin/roleplays/settings" method="get"><button type="submit" className="text-sm text-[var(--theme-link)] underline">Actualizar consulta</button></form>
    </div>
    <p className="text-sm text-[var(--text-secondary)]">Groq · Reservas internas acumuladas de todos los modelos y claves de cada categoría. Ventanas móviles, no reinicios a medianoche.</p>
    <div className="grid gap-3 md:grid-cols-2">
      <LedgerView title="Audio" ledger={usage.audio}/>
      <LedgerView title="Texto" ledger={usage.text}/>
    </div>
    <p className="text-xs text-[var(--text-secondary)]">No son cifras de facturación ni saldo del proveedor. Las reservas incluyen solicitudes con resultado incierto y no contemplan uso fuera de esta plataforma. Actualizar no llama a Groq.</p>
  </section>;
}
