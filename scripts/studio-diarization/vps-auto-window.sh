#!/bin/bash
# Run inside a disposable, resource-limited Debian/Node container only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
cd "$(dirname "$0")"
echo STUDIO_AUTO_WINDOW_START
node --test rttm.test.cjs diarize.test.cjs turn-embedding-diagnostic.test.cjs auto-turn-windows.test.cjs
apt-get -o Acquire::Retries=0 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update -qq
apt-get install -y --no-install-recommends ca-certificates curl bzip2 espeak ffmpeg python3 python3-numpy time > /tmp/studio-apt.log 2>&1
mkdir -p /tmp/studio-models /tmp/studio-engine
cd /tmp/studio-engine
printf '{"private":true}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=60000 --save-exact sherpa-onnx-node@2.0.3
npm ls --depth=0
cd /tmp/studio-models
curl --fail --location --silent --show-error --max-time 90 --max-filesize 32000000 --proto '=https' -o campplus.onnx https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx
echo '53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b  campplus.onnx' | sha256sum -c -
cd /lab
python3 generar.py
python3 -m unittest -v test_evaluar.py
# Reference files are read only by the scoring step, never the predictor.
# Freeze clustering candidates 0.45 / 0.55 from the previous clean-window experiment.
for silence in 0.2 0.3 0.4; do
  for scenario in consecutiva solapamientos; do
    echo "AUTO_WINDOW_CASE $silence $scenario"
    prefix="auto-$silence-$scenario"
    node --experimental-strip-types auto-turn-windows.cjs "$scenario.wav" "$prefix.json" /lab/local-vad.ts "$silence"
    if /usr/bin/time -f 'elapsed_seconds=%e max_rss_kb=%M' timeout 90s node turn-embedding-diagnostic.cjs "$scenario.wav" "$prefix.json" /tmp/studio-models/campplus.onnx /tmp/studio-engine "$prefix"; then
      for threshold in 0.45 0.55; do
        echo "AUTO_SCORE $silence $scenario $threshold"
        python3 evaluar.py "$scenario.rttm" "$prefix.$threshold.rttm"
      done
    else
      echo "AUTO_WINDOW_FAILED $silence $scenario"
    fi
  done
done
echo STUDIO_AUTO_WINDOW_COMPLETE
