import 'server-only';
import type { PoolClient } from 'pg';
import type { TextQuota } from './groq-text';
import { TranscriptionError } from './groq';

type Limits={tokensPerMinute:number;tokensPerDay:number;requestsPerMinute:number;requestsPerDay:number};
const ceilings:Readonly<Limits>=Object.freeze({tokensPerMinute:7200,tokensPerDay:180000,requestsPerMinute:27,requestsPerDay:900});
const variables={tokensPerMinute:'GROQ_TEXT_TOKENS_PER_MINUTE',tokensPerDay:'GROQ_TEXT_TOKENS_PER_DAY',requestsPerMinute:'GROQ_TEXT_REQUESTS_PER_MINUTE',requestsPerDay:'GROQ_TEXT_REQUESTS_PER_DAY'} as const;
function validate(limits:Limits){
  for(const key of Object.keys(ceilings) as (keyof Limits)[]){
    if(!Number.isSafeInteger(limits[key])||limits[key]<1||limits[key]>ceilings[key])throw new TranscriptionError('invalid_text_quota_configuration');
  }
}
export function readTextQuotaLimits(env:Record<string,string|undefined>):Limits{
  const limits={} as Limits;
  for(const key of Object.keys(variables) as (keyof Limits)[]){
    const raw=env[variables[key]];
    if(!raw||!/^\d+$/.test(raw))throw new TranscriptionError('text_quota_unconfirmed');
    limits[key]=Number(raw);
  }
  validate(limits);
  return limits;
}
// Conservative shared budget across text models and all credentials.
// Reservations are not actual provider token usage or billing evidence.
export function createPostgresTextQuota(pool:{connect():Promise<PoolClient>},limits:Limits):TextQuota{
  validate(limits);
  const budget={...limits};
  return {async reserve({model,estimatedTokens}){
    if(!['openai/gpt-oss-20b','openai/gpt-oss-120b'].includes(model)||!Number.isSafeInteger(estimatedTokens)||estimatedTokens<1||estimatedTokens>7200)
      throw new TranscriptionError('invalid_text_quota_reservation');
    let client:PoolClient|undefined;
    let discard=false;
    try{
      client=await pool.connect();
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '10s'");
      await client.query('SELECT pg_advisory_xact_lock(194,202611301)');
      const result=await client.query<{reserved:number}>(`
        WITH usage AS (
          SELECT COALESCE(SUM(estimated_tokens) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 minute'),0) AS minute_tokens,
            COALESCE(SUM(estimated_tokens),0) AS day_tokens,
            COUNT(*) FILTER (WHERE reserved_at>statement_timestamp()-interval '1 minute') AS minute_requests,
            COUNT(*) AS day_requests
          FROM transcription_private.text_quota_reservations
          WHERE reserved_at>statement_timestamp()-interval '24 hours'
        )
        INSERT INTO transcription_private.text_quota_reservations(model,estimated_tokens)
        SELECT $1,$2::integer FROM usage
        WHERE minute_tokens+$2::integer<=$3::integer AND day_tokens+$2::integer<=$4::integer
          AND minute_requests+1<=$5::integer AND day_requests+1<=$6::integer
        RETURNING 1 AS reserved`,[model,estimatedTokens,budget.tokensPerMinute,budget.tokensPerDay,budget.requestsPerMinute,budget.requestsPerDay]);
      await client.query('COMMIT');
      return result.rows.length===1;
    }catch{
      if(client){try{await client.query('ROLLBACK');}catch{discard=true;}}
      throw new TranscriptionError('text_quota_unavailable');
    }finally{client?.release(discard);}
  }};
}
