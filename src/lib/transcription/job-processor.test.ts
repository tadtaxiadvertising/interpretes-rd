// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { processOneTranscriptionJob } from './job-processor';
import { TranscriptionError } from './groq';
const env = {TRANSCRIPTION_ENABLED:'true',TRANSCRIPTION_WORKER_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true'};
const audio = new Blob(['fixture']);
function fixture() {
  const job = {id:'job',token:'lease',source_kind:'roleplay_response' as const,source_id:'cuid',source_sha256:createHash('sha256').update('fixture').digest('hex'),attempts:1};
  const jobs = {enqueue:vi.fn(),cancel:vi.fn(),recoverExpired:vi.fn().mockResolvedValue(0),claim:vi.fn().mockResolvedValue(job),beginDispatch:vi.fn().mockResolvedValue(true),complete:vi.fn().mockResolvedValue(true),deferLocalQuota:vi.fn().mockResolvedValue(true),fail:vi.fn().mockResolvedValue(true)};
  const manager = {transcribe:vi.fn().mockResolvedValue({provider:'groq',text:'Hola',segments:[]})};
  const load = vi.fn().mockResolvedValue({audio,filename:'test.wav',audioSeconds:10});
  return {jobs,manager,load};
}
describe('transcription job processor', () => {
  it('does nothing when disabled', async () => {
    const {jobs,manager,load} = fixture();
    expect(await processOneTranscriptionJob(jobs,manager,load,{})).toBe('disabled');
    expect(jobs.claim).not.toHaveBeenCalled();
  });
  it('fences dispatch before API and persists result once', async () => {
    const {jobs,manager,load} = fixture();
    expect(await processOneTranscriptionJob(jobs,manager,load,env)).toBe('completed');
    expect(jobs.beginDispatch.mock.invocationCallOrder[0]).toBeLessThan(manager.transcribe.mock.invocationCallOrder[0]);
    expect(jobs.complete).toHaveBeenCalledTimes(1);
  });
  it('rejects modified source bytes before dispatch', async () => {
    const {jobs,manager,load} = fixture();
    load.mockResolvedValue({audio:new Blob(['changed']),filename:'test.wav',audioSeconds:10});
    expect(await processOneTranscriptionJob(jobs,manager,load,env)).toBe('failed');
    expect(jobs.beginDispatch).not.toHaveBeenCalled();
    expect(manager.transcribe).not.toHaveBeenCalled();
  });
  it('never sends audio when dispatch fence is lost', async () => {
    const {jobs,manager,load} = fixture();
    jobs.beginDispatch.mockResolvedValue(false);
    expect(await processOneTranscriptionJob(jobs,manager,load,env)).toBe('lease_lost');
    expect(manager.transcribe).not.toHaveBeenCalled();
  });
  it('defers only proven local exhaustion', async () => {
    const {jobs,manager,load} = fixture();
    manager.transcribe.mockRejectedValue(new TranscriptionError('all_local_quotas_exhausted'));
    expect(await processOneTranscriptionJob(jobs,manager,load,env)).toBe('deferred');
    expect(jobs.deferLocalQuota).toHaveBeenCalledTimes(1);
  });
  it('quarantines uncertain provider outcomes without retrying', async () => {
    const {jobs,manager,load} = fixture();
    manager.transcribe.mockRejectedValue(new Error('timeout'));
    expect(await processOneTranscriptionJob(jobs,manager,load,env)).toBe('review_required');
    expect(manager.transcribe).toHaveBeenCalledTimes(1);
    expect(jobs.deferLocalQuota).not.toHaveBeenCalled();
  });
});
