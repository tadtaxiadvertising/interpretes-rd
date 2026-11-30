import 'server-only';
import prisma from '@/lib/prisma';
import { getTranscriptionAdminStatus } from './admin-status';
import { readTextQuotaLimits } from './text-quota';

type Env=Record<string,string|undefined>;
type Metric={label:string;reserved:number;limit:number|null;unit:'seconds'|'tokens'|'requests'};
type Ledger={status:'available';metrics:Metric[];asOf:string}|{status:'unavailable'}|{status:'disabled'};
type Aggregate={short_units:bigint;day_units:bigint;minute_requests:bigint;day_requests:bigint;as_of:Date};
function safeNumber(value:bigint):number {
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<0)throw new Error('invalid_aggregate');
  return n;
}
function snapshot(row:Aggregate|undefined,unit:'seconds'|'tokens',shortLabel:string,limits:readonly (number|null)[]):Ledger {
  if(!row)return {status:'unavailable'};
  return {status:'available',asOf:row.as_of.toISOString(),metrics:[
    {label:shortLabel,reserved:safeNumber(row.short_units),limit:limits[0],unit},
    {label:'Últimas 24 horas',reserved:safeNumber(row.day_units),limit:limits[1],unit},
    {label:'Solicitudes · último minuto',reserved:safeNumber(row.minute_requests),limit:limits[2],unit:'requests'},
    {label:'Solicitudes · últimas 24 horas',reserved:safeNumber(row.day_requests),limit:limits[3],unit:'requests'},
  ]};
}
async function readAudio(env:Env):Promise<Ledger>{
  const {limits}=getTranscriptionAdminStatus(env);
  try {
    const [row]=await prisma.$queryRaw<Aggregate[]>`
      SELECT COALESCE(SUM(audio_seconds) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 hour'),0)::bigint AS short_units,
        COALESCE(SUM(audio_seconds),0)::bigint AS day_units,
        COUNT(*) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 minute') AS minute_requests,
        COUNT(*) AS day_requests,statement_timestamp() AS as_of
      FROM transcription_private.quota_reservations
      WHERE provider='groq' AND reserved_at>statement_timestamp()-interval '24 hours'
    `;
    return snapshot(row,'seconds','Última hora',[limits.secondsPerHour,limits.secondsPerDay,limits.requestsPerMinute,limits.requestsPerDay]);
  }catch{return {status:'unavailable'};}
}
async function readText(env:Env):Promise<Ledger>{
  let limits:readonly (number|null)[]=[null,null,null,null];
  try{const q=readTextQuotaLimits(env);limits=[q.tokensPerMinute,q.tokensPerDay,q.requestsPerMinute,q.requestsPerDay];}catch{/* Missing budgets are not zero or unlimited. */}
  try {
    const [row]=await prisma.$queryRaw<Aggregate[]>`
      SELECT COALESCE(SUM(estimated_tokens) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 minute'),0)::bigint AS short_units,
        COALESCE(SUM(estimated_tokens),0)::bigint AS day_units,
        COUNT(*) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 minute') AS minute_requests,
        COUNT(*) AS day_requests,statement_timestamp() AS as_of
      FROM transcription_private.text_quota_reservations
      WHERE reserved_at>statement_timestamp()-interval '24 hours'
    `;
    return snapshot(row,'tokens','Último minuto',limits);
  }catch{return {status:'unavailable'};}
}
export async function getTranscriptionUsage(env:Env=process.env):Promise<{audio:Ledger;text:Ledger}>{
  if(env.TRANSCRIPTION_USAGE_MONITOR_ENABLED!=='true')return {audio:{status:'disabled'},text:{status:'disabled'}};
  const [audio,text]=await Promise.all([readAudio(env),readText(env)]);
  return {audio,text};
}
export type TranscriptionUsage=Awaited<ReturnType<typeof getTranscriptionUsage>>;
