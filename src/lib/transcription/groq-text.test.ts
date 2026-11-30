// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createGroqTextReviewer } from './groq-text';
const env = {TRANSCRIPTION_ENABLED:'true',TRANSCRIPTION_TEXT_ENABLED:'true',TRANSCRIPTION_FREE_ONLY:'true',GROQ_FREE_TIER_CONFIRMED:'true',GROQ_EXTERNAL_TEXT_APPROVED:'true',GROQ_API_KEY:'fixture'};
const original = 'hola mundo';
function reply(suggestions: unknown, finish_reason = 'stop') {
  return new Response(JSON.stringify({choices:[{finish_reason,message:{content:JSON.stringify({suggestions})}}]}));
}
describe('Groq text review', () => {
  it('returns advisory edits without modifying the original', async () => {
    const suggestions = [{excerpt:'hola',suggestion:'Hola',reason:'Capitalization'}];
    const reserve = vi.fn().mockResolvedValue(true);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(suggestions));
    expect(await createGroqTextReviewer({reserve},env,fetcher).review(original)).toEqual({original,suggestions,model:'openai/gpt-oss-20b'});
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(fetcher.mock.invocationCallOrder[0]);
    const request = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(request.response_format.json_schema.strict).toBe(true);
    expect(request.max_completion_tokens).toBe(1024);
  });
  it('requires separate text privacy approval', () => {
    expect(() => createGroqTextReviewer({reserve:vi.fn()},{...env,GROQ_EXTERNAL_TEXT_APPROVED:'false'})).toThrow('external_text_unapproved');
  });
  it('does not call the API without budget', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(createGroqTextReviewer({reserve:vi.fn().mockResolvedValue(false)},env,fetcher).review(original)).rejects.toMatchObject({code:'local_text_quota_exhausted'});
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects invented evidence', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply([{excerpt:'invented',suggestion:'x',reason:'x'}]));
    await expect(createGroqTextReviewer({reserve:vi.fn().mockResolvedValue(true)},env,fetcher).review(original)).rejects.toMatchObject({code:'invalid_response'});
  });
  it('rejects truncated replies and avoids retrying', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply([],'length'));
    await expect(createGroqTextReviewer({reserve:vi.fn().mockResolvedValue(true)},env,fetcher).review(original)).rejects.toMatchObject({code:'invalid_response'});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects excessive input before quota reservation', async () => {
    const reserve = vi.fn();
    await expect(createGroqTextReviewer({reserve},env).review('a'.repeat(4001))).rejects.toMatchObject({code:'invalid_text_length'});
    expect(reserve).not.toHaveBeenCalled();
  });
});
