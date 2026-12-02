#!/bin/bash
# Run inside a disposable, resource-limited Debian/Node container only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
cd "$(dirname "$0")"
echo STUDIO_LAB_START
node --test rttm.test.cjs diarize.test.cjs
apt-get -o Acquire::Retries=0 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update -qq
apt-get install -y --no-install-recommends ca-certificates curl bzip2 espeak ffmpeg python3 python3-numpy time > /tmp/studio-apt.log 2>&1
mkdir -p /tmp/studio-models /tmp/studio-engine
cd /tmp/studio-engine
printf '{"private":true}\n' > package.json
npm install --ignore-scripts --no-audit --no-fund --fetch-retries=0 --fetch-timeout=60000 --save-exact sherpa-onnx-node@2.0.3
npm ls --depth=0
cd /tmp/studio-models
curl --fail --location --silent --show-error --max-time 90 --max-filesize 7000000 --proto '=https' -o segmentation.tar.bz2 https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2
test "$(stat -c %s segmentation.tar.bz2)" = 6958444
tar -xjOf segmentation.tar.bz2 sherpa-onnx-pyannote-segmentation-3-0/model.onnx > segmentation.onnx
curl --fail --location --silent --show-error --max-time 90 --max-filesize 40000000 --proto '=https' -o embedding.onnx https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx
echo 'f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498  embedding.onnx' | sha256sum -c -
sha256sum segmentation.tar.bz2 segmentation.onnx embedding.onnx
cd /lab
python3 generar.py
python3 -m unittest -v test_evaluar.py
for scenario in consecutiva solapamientos; do
  echo "STUDIO_LAB_SCENARIO $scenario"
  /usr/bin/time -f 'elapsed_seconds=%e max_rss_kb=%M' timeout 90s node diarize.cjs "$scenario.wav" /tmp/studio-models/segmentation.onnx /tmp/studio-models/embedding.onnx "$scenario.prediction.rttm" /tmp/studio-engine
  python3 evaluar.py "$scenario.rttm" "$scenario.prediction.rttm"
done
echo STUDIO_LAB_COMPLETE
