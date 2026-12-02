#!/bin/bash
# Run inside a disposable, resource-limited Debian/Node container only.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
cd "$(dirname "$0")"
echo STUDIO_SWEEP_START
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
# Pin the exact segmentation archive from the previous VPS experiment.
echo '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488  segmentation.tar.bz2' | sha256sum -c -
download() {
  curl --fail --location --silent --show-error --max-time 60 --max-filesize 32000000 --proto '=https' -o "$1.onnx" "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/$2"
  echo "$3  $1.onnx" | sha256sum -c -
}
download campplus 3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx 53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b
download wespeaker wespeaker_en_voxceleb_resnet34_LM.onnx e9848563da86f263117134dfd7ad63c92355b37de492b55e325400c9d9c39012
cd /lab
python3 generar.py
python3 -m unittest -v test_evaluar.py
# Same segmentation, inputs, default automatic count. Compare two embeddings and
# a smaller distance threshold for the baseline. No forced number of voices.
for entry in embedding:0.35 campplus:0.5 wespeaker:0.5; do
  model="${entry%:*}"; threshold="${entry#*:}"
  for scenario in consecutiva solapamientos; do
    echo "STUDIO_SWEEP_CASE $model $threshold $scenario"
    output="$scenario.$model.$threshold.rttm"
    if /usr/bin/time -f 'elapsed_seconds=%e max_rss_kb=%M' timeout 80s node diarize.cjs "$scenario.wav" /tmp/studio-models/segmentation.onnx "/tmp/studio-models/$model.onnx" "$output" /tmp/studio-engine -1 "$threshold"; then
      python3 evaluar.py "$scenario.rttm" "$output"
    else
      echo "STUDIO_SWEEP_CASE_FAILED $model $threshold $scenario"
    fi
  done
done
echo STUDIO_SWEEP_COMPLETE
