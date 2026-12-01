#!/usr/bin/env bash
# Builds Frozen's engines on a GPU pod, once, and packs them onto the global volume.
#
# The pod's own disk is wiped whenever it stops, and the global volume can't hold a Python environment (it
# has no permission bits, so nothing on it can be run). So the environments and programs are built here on
# the pod's disk, then packed into one archive on the volume, which start.sh unpacks on every later start in
# about a minute:
#
#   $RUNTIME/ComfyUI          ComfyUI with ComfyUI-GGUF, and its environment in venv-comfy
#   $RUNTIME/venv-tts         the voice service's environment (tts/requirements.txt)
#   $RUNTIME/venv-caption     the caption service's environment (caption/requirements.txt)
#   $RUNTIME/llama.cpp/bin    llama-server, built for CUDA
#
# The versions are the ones the PC runs, so a job does the same on both.
#
# Usage (after the PC copied the app to $APP):  bash $APP/pod/setup.sh
# Run it again after changing a version below; it rebuilds what is missing and repacks.

set -euo pipefail

APP=${FROZEN_APP:-/opt/frozen-app}
RUNTIME=${FROZEN_RUNTIME:-/opt/frozen-runtime}
VOLUME=${FROZEN_VOLUME:-/workspace_global/frozen}
ARCHIVE="$VOLUME/runtime.tar.zst"

COMFY_REF=v0.46.1
COMFY_GGUF_REPO=https://github.com/city96/ComfyUI-GGUF
LLAMA_REF=${LLAMA_REF:-master}
# Ampere (A6000, A40), Ada (L40S, L40, RTX 6000 Ada) and Hopper (H100): the 48 GB-and-up cards a pod may get
CUDA_ARCHITECTURES="86;89;90"

# The image's CUDA compiler, which a non-interactive SSH session doesn't have on its PATH
export PATH="/usr/local/cuda/bin:$PATH"
export CUDACXX=/usr/local/cuda/bin/nvcc

log() { printf '\n== %s\n' "$*"; }

# nproc counts the host's cores (128); the pod gets a share of them, set by its CPU quota
cpu_count() {
  local quota period
  quota=$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us 2>/dev/null || cut -d" " -f1 /sys/fs/cgroup/cpu.max 2>/dev/null || echo max)
  period=$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us 2>/dev/null || cut -d" " -f2 /sys/fs/cgroup/cpu.max 2>/dev/null || echo 100000)
  if [[ "$quota" =~ ^[0-9]+$ ]] && [ "$quota" -gt 0 ]; then echo $((quota / period)); else nproc; fi
}

log "System packages"
apt-get update -qq
apt-get install -y -qq git zstd cmake build-essential ffmpeg libsndfile1 libcurl4-openssl-dev >/dev/null
command -v uv >/dev/null || python3 -m pip install --quiet uv

mkdir -p "$RUNTIME" "$VOLUME"

log "ComfyUI $COMFY_REF"
if [ ! -d "$RUNTIME/ComfyUI/.git" ]; then
  git clone --quiet https://github.com/comfyanonymous/ComfyUI "$RUNTIME/ComfyUI"
fi
git -C "$RUNTIME/ComfyUI" fetch --quiet --tags
git -C "$RUNTIME/ComfyUI" checkout --quiet "$COMFY_REF"
if [ ! -d "$RUNTIME/ComfyUI/custom_nodes/ComfyUI-GGUF" ]; then
  git clone --quiet "$COMFY_GGUF_REPO" "$RUNTIME/ComfyUI/custom_nodes/ComfyUI-GGUF"
fi
if [ ! -x "$RUNTIME/venv-comfy/bin/python" ]; then
  uv venv --quiet --python 3.12 "$RUNTIME/venv-comfy"
fi
uv pip install --quiet --python "$RUNTIME/venv-comfy/bin/python" \
  torch==2.12.1 torchvision==0.27.1 torchaudio==2.11.0 --index-url https://download.pytorch.org/whl/cu130
uv pip install --quiet --python "$RUNTIME/venv-comfy/bin/python" \
  -r "$RUNTIME/ComfyUI/requirements.txt" \
  -r "$RUNTIME/ComfyUI/custom_nodes/ComfyUI-GGUF/requirements.txt"

log "Voice environment"
if [ ! -x "$RUNTIME/venv-tts/bin/python" ]; then
  uv venv --quiet --python 3.12 "$RUNTIME/venv-tts"
fi
uv pip install --quiet --python "$RUNTIME/venv-tts/bin/python" \
  torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cu128
uv pip install --quiet --python "$RUNTIME/venv-tts/bin/python" -r "$APP/tts/requirements.txt" \
  qwen-tts==0.1.1 voxcpm==2.0.3 transformers==4.57.3 accelerate==1.12.0

log "Caption environment"
if [ ! -x "$RUNTIME/venv-caption/bin/python" ]; then
  uv venv --quiet --python 3.12 "$RUNTIME/venv-caption"
fi
uv pip install --quiet --python "$RUNTIME/venv-caption/bin/python" \
  torch==2.7.1 torchvision==0.22.1 --index-url https://download.pytorch.org/whl/cu128
uv pip install --quiet --python "$RUNTIME/venv-caption/bin/python" -r "$APP/caption/requirements.txt" \
  transformers==5.23.0

log "llama.cpp ($LLAMA_REF), for CUDA $CUDA_ARCHITECTURES"
if ! "$RUNTIME/llama.cpp/bin/llama-server" --version >/dev/null 2>&1; then
  rm -rf "$RUNTIME/llama.cpp"
  source_dir=$(mktemp -d)
  git clone --quiet --depth 1 --branch "$LLAMA_REF" https://github.com/ggml-org/llama.cpp "$source_dir"
  # Static, so the server is one file that runs wherever it is unpacked (a shared build looks for its
  # libraries where it was built)
  cmake -S "$source_dir" -B "$source_dir/build" -DGGML_CUDA=ON -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF -DCMAKE_CUDA_ARCHITECTURES="$CUDA_ARCHITECTURES" \
    -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF >/dev/null
  cmake --build "$source_dir/build" --target llama-server -j "$(cpu_count)" >/dev/null
  mkdir -p "$RUNTIME/llama.cpp/bin"
  cp "$source_dir/build/bin/llama-server" "$RUNTIME/llama.cpp/bin/"
  rm -rf "$source_dir"
  "$RUNTIME/llama.cpp/bin/llama-server" --version
fi

log "Packing $RUNTIME onto the volume"
# The volume can't rename atomically, so a marker written last says the archive is whole
rm -f "$VOLUME/runtime.ok"
tar -C "$(dirname "$RUNTIME")" -cf - "$(basename "$RUNTIME")" | zstd -q -T0 -3 -o "$ARCHIVE" -f
date -u +%Y-%m-%dT%H:%M:%SZ >"$VOLUME/runtime.ok"
du -h "$ARCHIVE"

log "Done. start.sh unpacks this on the next starts."
