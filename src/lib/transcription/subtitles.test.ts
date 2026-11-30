import { describe, expect, it } from 'vitest';
import { exportTranscriptSubtitles } from './subtitles';
describe('subtitle export', () => {
  const segments = [{start:0,end:1.234,text:'Hola'},{start:3601,end:3602,text:'Hello'}];
  it('generates numbered SRT with millisecond timestamps', () => {
    expect(exportTranscriptSubtitles(segments,'srt')).toBe('1\n00:00:00,000 --> 00:00:01,234\nHola\n\n2\n01:00:01,000 --> 01:00:02,000\nHello\n');
  });
  it('generates WebVTT with escaped cue text', () => {
    expect(exportTranscriptSubtitles([{start:0,end:1,text:'<b>Hi</b>\n\n&'}],'vtt')).toBe('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n&lt;b&gt;Hi&lt;/b&gt; &amp;\n');
  });
  it('rejects missing, reversed and non-finite timestamps', () => {
    expect(() => exportTranscriptSubtitles([],'srt')).toThrow('missing_segments');
    expect(() => exportTranscriptSubtitles([{start:2,end:1,text:'x'}],'srt')).toThrow('invalid_segment');
    expect(() => exportTranscriptSubtitles([{start:0,end:Infinity,text:'x'}],'vtt')).toThrow('invalid_segment');
  });
});
