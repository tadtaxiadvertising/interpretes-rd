#!/bin/bash
# Run inside a disposable, resource-limited Debian/Node container only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
cd "$(dirname "$0")"
echo STUDIO_HELDOUT_START
node --test rttm.test.cjs diarize.test.cjs turn-embedding-diagnostic.test.cjs auto-turn-windows.test.cjs boundary-review.test.cjs speaker-change.test.cjs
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
# Existing evaluator regression requires the original synthetic reference.
python3 generar.py
python3 -m unittest -v test_evaluar.py
python3 generar-heldout.py
# Thresholds and gates are frozen before these recordings are scored.
for scenario in heldout-billing-clean heldout-billing-rapid heldout-billing-phone heldout-delivery-clean heldout-delivery-rapid heldout-delivery-phone; do
  echo "HELDOUT_CASE $scenario"
  /usr/bin/time -f 'elapsed_seconds=%e max_rss_kb=%M' timeout 45s node --experimental-strip-types speaker-change.cjs "$scenario.wav" /lab/local-vad.ts /tmp/studio-models/campplus.onnx /tmp/studio-engine "change-$scenario"
done
python3 score-heldout.py
echo STUDIO_HELDOUT_COMPLETE
