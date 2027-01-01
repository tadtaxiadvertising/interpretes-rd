import 'dotenv/config';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {Client} from 'pg';
import {createClient} from '@supabase/supabase-js';
import {normalizeDirectDatabaseUrl} from './normalize-direct-database-url';
import {createDatabasePoolConfig} from '../src/lib/database-pool-config';
import {matchesHostedOpeningProject} from './roleplay-opening-retired-cleanup';
import {cleanupAllowed,cleanupExpiredStudioSource} from '../src/lib/transcription/studio-source-cleanup';

async function main(){
  const args=process.argv.slice(2);
  if(args.length!==1||!['--check-only','--apply'].includes(args[0]))throw Error('invalid_mode');
  const apply=args[0]==='--apply';
  if(apply&&!cleanupAllowed(process.env))throw Error('cleanup_blocked');
  const direct=normalizeDirectDatabaseUrl(process.env.DIRECT_URL);
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL||process.env.SUPABASE_URL;
  const key=process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!key||!matchesHostedOpeningProject(url,direct))throw Error('project_mismatch');
  const config=createDatabasePoolConfig(direct,readFileSync(join(process.cwd(),'certs','prod-ca-2021.crt'),'utf8'));
  const client=new Client({connectionString:config.connectionString,ssl:config.ssl,connectionTimeoutMillis:10000,statement_timeout:10000,query_timeout:10000,application_name:'interpretes-transcription-cleanup'});
  client.on('error',()=>{/* query or transaction failure determines outcome */});
  const storage=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>{
    const signals=[AbortSignal.timeout(20000)];if(init?.signal)signals.push(init.signal);
    return fetch(input,{...init,signal:AbortSignal.any(signals),redirect:'error'});
  }}}).storage;
  try{
    await client.connect();
    const result=await cleanupExpiredStudioSource(client,storage,apply);
    console.log((apply?'Cleanup':'Preview')+': '+JSON.stringify(result));
  }finally{await client.end();}
}
void main().catch(()=>{console.error('Cleanup not confirmed. Review storage inventory before repeating.');process.exitCode=1;});
