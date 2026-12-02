#!/usr/bin/env node
'use strict';
const { statSync, readFileSync, writeFileSync } = require('node:fs');
const { resolve, extname } = require('node:path');
const { createRequire } = require('node:module');
const { toRttm } = require('./rttm.cjs');
const { inspectMonoPcm } = require('./wav.cjs');

// Deliberately separate from Next.js and its production dependency graph.
// Run in an isolated local environment with model files already approved.
function run(argv) {
  if (argv.length < 5 || argv.length > 7) throw new Error('usage');
  const [wav,segmentation,embedding,output,engineDir,count,rawThreshold] = argv;
  if (extname(wav).toLowerCase() !== '.wav' || extname(output).toLowerCase() !== '.rttm') throw new Error('file_extension');
  const speakers = count === undefined ? -1 : Number(count);
  if (speakers !== -1 && (!Number.isSafeInteger(speakers)||speakers<1||speakers>10)) throw new Error('speaker_count');
  const threshold = rawThreshold === undefined ? 0.5 : Number(rawThreshold);
  if (!Number.isFinite(threshold) || threshold < 0.1 || threshold > 0.9 || (rawThreshold !== undefined && speakers !== -1)) throw new Error('clustering_threshold');
  const audio = resolve(wav);
  const models = [resolve(segmentation),resolve(embedding)];
  for (const model of models) {
    const st = statSync(model);
    if (!st.isFile()||st.size<1||st.size>1024*1024*1024) throw new Error('model_file');
  }
  const size=statSync(audio);
  if(!size.isFile()||size.size<44||size.size>10_000_000)throw new Error('audio_size');
  const expectedSamples=inspectMonoPcm(readFileSync(audio));
  const localRequire=createRequire(resolve(engineDir,'package.json'));
  const sherpa=localRequire('sherpa-onnx-node');
  const wave=sherpa.readWave(audio);
  if(wave.sampleRate!==16000 || !(wave.samples instanceof Float32Array) ||
      !wave.samples.length || wave.samples.length!==expectedSamples || wave.samples.length>16000*300)throw new Error('audio_format');
  for(const sample of wave.samples) if(!Number.isFinite(sample)||Math.abs(sample)>1.0001)throw new Error('audio_samples');
  const diarizer=new sherpa.OfflineSpeakerDiarization({
    segmentation:{pyannote:{model:models[0]},provider:'cpu',numThreads:1,debug:false},
    embedding:{model:models[1],provider:'cpu',numThreads:1,debug:false},
    clustering:{numClusters:speakers,threshold},
    minDurationOn:0.2,minDurationOff:0.3,
  });
  if(diarizer.sampleRate!==wave.sampleRate)throw new Error('model_sample_rate');
  const result=diarizer.process(wave.samples);
  const rttm=toRttm(result,wave.samples.length/16000);
  // Never replace an existing file; no source names or transcripts in output.
  writeFileSync(resolve(output),rttm,{flag:'wx',mode:0o600});
  console.log('RTTM generado. Revisa los grupos y solapamientos antes de asignar roles.');
}
if(require.main===module){
  try{run(process.argv.slice(2));}
  catch(error){
    const known=new Set(['usage','file_extension','speaker_count','clustering_threshold','model_file','audio_size','audio_format','audio_samples','model_sample_rate','invalid_segments','invalid_segment','invalid_rounded_segment','too_many_groups']);
    console.error('Diarización local no completada: '+(known.has(error?.message)?error.message:'engine_or_file_error'));
    console.error('Uso: node diarize.cjs audio.wav segmentacion.onnx embedding.onnx resultado.rttm directorio_motor [numero_voces [-1 para automático] [umbral]]');
    process.exitCode=1;
  }
}
