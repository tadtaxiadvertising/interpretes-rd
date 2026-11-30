// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getTranscriptionAdminStatus } from './admin-status';
const env = {
  TRANSCRIPTION_ENABLED:'true',
  TRANSCRIPTION_FREE_ONLY:'true',
  GROQ_FREE_TIER_CONFIRMED:'true',
  GROQ_EXTERNAL_AUDIO_APPROVED:'true',
  GROQ_API_KEY:'private-fixture-secret',
  FRONTEND_ORIGIN:'https://studio.example.test',
  GROQ_AUDIO_SECONDS_PER_HOUR:'6480',
  GROQ_AUDIO_SECONDS_PER_DAY:'25920',
  GROQ_AUDIO_REQUESTS_PER_MINUTE:'18',
  GROQ_AUDIO_REQUESTS_PER_DAY:'1800',
};
describe('transcription administrator diagnostics',()=>{
  it('reports disabled configuration by default',()=>{
    expect(getTranscriptionAdminStatus({})).toMatchObject({enabled:false,credentialPresent:false,configurationReady:false,quotasConfigured:false});
  });
  it('returns only sanitized settings and confirmed internal budgets',()=>{
    const status=getTranscriptionAdminStatus(env);
    expect(status).toMatchObject({configurationReady:true,credentialPresent:true,quotasConfigured:true,limits:{secondsPerHour:6480,secondsPerDay:25920,requestsPerMinute:18,requestsPerDay:1800}});
    expect(JSON.stringify(status)).not.toContain(env.GROQ_API_KEY);
    expect(JSON.stringify(status)).not.toContain(env.FRONTEND_ORIGIN);
  });
  it('does not disclose invalid model or priority values',()=>{
    const status=getTranscriptionAdminStatus({...env,GROQ_TRANSCRIPTION_MODEL:'secret-invalid',GROQ_TEXT_MODEL:'secret-invalid',TRANSCRIPTION_PROVIDER_PRIORITY:'secret-invalid'});
    expect(status).toMatchObject({audioModel:null,textModel:null,priorityValid:false,configurationReady:false});
    expect(JSON.stringify(status)).not.toContain('secret-invalid');
  });
  it.each(['','0','-1','1.5','1e3','6481','9999999999999999999'])('rejects invalid audio budget %s',value=>{
    expect(getTranscriptionAdminStatus({...env,GROQ_AUDIO_SECONDS_PER_HOUR:value})).toMatchObject({configurationReady:false,quotasConfigured:false,limits:{secondsPerHour:null}});
  });
  it('requires explicit billing and audio authorization',()=>{
    expect(getTranscriptionAdminStatus({...env,GROQ_FREE_TIER_CONFIRMED:'false'}).configurationReady).toBe(false);
    expect(getTranscriptionAdminStatus({...env,GROQ_EXTERNAL_AUDIO_APPROVED:'false'}).configurationReady).toBe(false);
  });
});
