// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/prisma',()=>({default:{$queryRaw:vi.fn()}}));
import prisma from '@/lib/prisma';
import { getTranscriptionUsage } from './usage-monitor';
const enabled={TRANSCRIPTION_USAGE_MONITOR_ENABLED:'true'};
const env={...enabled,GROQ_AUDIO_SECONDS_PER_HOUR:'6480',GROQ_AUDIO_SECONDS_PER_DAY:'25920',GROQ_AUDIO_REQUESTS_PER_MINUTE:'18',GROQ_AUDIO_REQUESTS_PER_DAY:'1800',GROQ_TEXT_TOKENS_PER_MINUTE:'7200',GROQ_TEXT_TOKENS_PER_DAY:'180000',GROQ_TEXT_REQUESTS_PER_MINUTE:'27',GROQ_TEXT_REQUESTS_PER_DAY:'900'};
const as_of=new Date('2026-11-30T04:00:00Z');
const row={short_units:120n,day_units:600n,minute_requests:1n,day_requests:5n,as_of};
describe('transcription budget monitor',()=>{
  beforeEach(()=>vi.resetAllMocks());
  it('does not access the database when disabled',async()=>{
    expect(await getTranscriptionUsage({})).toEqual({audio:{status:'disabled'},text:{status:'disabled'}});
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it('reports only aggregates with matching rolling windows and limits',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([row]);
    const result=await getTranscriptionUsage(env);
    expect(result.audio).toMatchObject({status:'available',asOf:as_of.toISOString(),metrics:[{reserved:120,limit:6480,unit:'seconds'},{reserved:600,limit:25920},{reserved:1,limit:18},{reserved:5,limit:1800}]});
    expect(result.text).toMatchObject({status:'available',metrics:[{reserved:120,limit:7200,unit:'tokens'},{reserved:600,limit:180000},{reserved:1,limit:27},{reserved:5,limit:900}]});
    expect(String(vi.mocked(prisma.$queryRaw).mock.calls[0][0])).toContain("interval '1 hour'");
    expect(String(vi.mocked(prisma.$queryRaw).mock.calls[1][0])).toContain("interval '1 minute'");
  });
  it('shows unknown budgets rather than inventing limits',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValue([row]);
    const result=await getTranscriptionUsage(enabled);
    if(result.audio.status!=='available'||result.text.status!=='available')throw Error('expected aggregates');
    expect([...result.audio.metrics,...result.text.metrics].every(m=>m.limit===null)).toBe(true);
  });
  it('reports unavailable ledgers independently, without leaking exceptions',async()=>{
    vi.mocked(prisma.$queryRaw).mockRejectedValueOnce(new Error('private database detail')).mockResolvedValueOnce([row]);
    const result=await getTranscriptionUsage(env);
    expect(result.audio).toEqual({status:'unavailable'});
    expect(result.text.status).toBe('available');
    expect(JSON.stringify(result)).not.toContain('private database detail');
  });
  it('distinguishes genuinely empty ledgers from missing rows',async()=>{
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{...row,short_units:0n,day_units:0n,minute_requests:0n,day_requests:0n}]).mockResolvedValueOnce([]);
    const result=await getTranscriptionUsage(env);
    expect(result.audio).toMatchObject({status:'available',metrics:[{reserved:0},{reserved:0},{reserved:0},{reserved:0}]});
    expect(result.text).toEqual({status:'unavailable'});
  });
});
