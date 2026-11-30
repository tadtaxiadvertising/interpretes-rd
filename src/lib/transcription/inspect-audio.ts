import 'server-only';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';
import { parseFinalFfmpegOutputSeconds } from '@/lib/roleplay-studio/ffmpeg-progress';
import { TranscriptionError } from './groq';

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_SECONDS = 1800;
const DECODE_TIMEOUT_MS = 45_000;

// Decode the first MP3 audio stream, rather than trusting container metadata
// or client duration. No external protocols, filenames or shell interpolation.
export async function inspectTranscriptionMp3(audio: Blob, signal?: AbortSignal): Promise<number> {
  if (!ffmpegPath || audio.size < 1 || audio.size > MAX_BYTES || signal?.aborted) {
    throw new TranscriptionError('audio_inspection_unavailable');
  }
  const input = Buffer.from(await audio.arrayBuffer());
  if (signal?.aborted) throw new TranscriptionError('audio_inspection_cancelled');
  const executable = ffmpegPath;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-hide_banner','-loglevel','error','-nostdin','-nostats',
      '-protocol_whitelist','pipe','-f','mp3','-i','pipe:0',
      '-map','0:a:0','-t',String(MAX_SECONDS+1),
      '-progress','pipe:1','-f','null','-',
    ], {stdio:'pipe'});
    let progress = '', settled = false, stopped = false;
    const finish = (value?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
      if (value === undefined) reject(new TranscriptionError('audio_inspection_failed'));
      else resolve(value);
    };
    const abort = () => { stopped = true; child.kill('SIGKILL'); };
    const timer = setTimeout(abort,DECODE_TIMEOUT_MS);
    signal?.addEventListener('abort',abort,{once:true});
    if (signal?.aborted) abort();
    child.stderr.resume();
    child.stdout.on('data',(part:Buffer) => { progress = (progress+part.toString('utf8')).slice(-32000); });
    child.stdin.on('error',() => { /* process exit determines outcome */ });
    child.on('error',() => finish());
    child.on('close',code => {
      if (code !== 0 || stopped || signal?.aborted) { finish(); return; }
      const duration = parseFinalFfmpegOutputSeconds(progress);
      if (duration === null || !Number.isFinite(duration) || duration < 0.1 || duration > MAX_SECONDS) finish();
      else finish(duration);
    });
    child.stdin.end(input);
  });
}
