#!/bin/bash
# Run inside a disposable, resource-limited Debian/Node container only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
cd "$(dirname "$0")"
echo STUDIO_BOUNDARY_START
node --test rttm.test.cjs diarize.test.cjs turn-embedding-diagnostic.test.cjs auto-turn-windows.test.cjs boundary-review.test.cjs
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
python3 generar-alternativo.py
# Same frozen clustering threshold in every case; all predictions scored.
for scenario in consecutiva solapamientos alternativa-consecutiva alternativa-solapamientos; do
  for profile in baseline sensitive moderate; do
    echo "BOUNDARY_CASE $scenario $profile"
    prefix="boundary-$scenario-$profile"
    /usr/bin/time -f 'elapsed_seconds=%e max_rss_kb=%M' timeout 30s node --experimental-strip-types boundary-review.cjs "$scenario.wav" /lab/local-vad.ts /tmp/studio-models/campplus.onnx /tmp/studio-engine "$prefix" "$profile"
    for mode in all guarded; do
      echo "BOUNDARY_SCORE $scenario $profile $mode"
      python3 evaluar.py "$scenario.rttm" "$prefix.$mode.rttm"
    done
  done
done
echo STUDIO_BOUNDARY_COMPLETE
