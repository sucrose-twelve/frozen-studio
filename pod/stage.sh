#!/usr/bin/env bash
# Copies the models from the global volume to the pod's own disk.
#
# The volume reads a file end to end quickly (about 350 MB/s with cp), but the reads a model load makes are
# small and many, and each costs a round trip: VoxCPM2 took 110 s to load from it, ComfyUI read an 18 GB text
# encoder at about 40 MB/s (over 5 minutes, with or without mmap). From the pod's disk the same loads take
# seconds.
#
# After every start it copies ComfyUI's models (the image models, their LoRAs, VAEs and upscaler, and
# BiRefNet): image jobs are what the pod runs most, and ComfyUI reads its files itself, so they can't be
# copied when a job asks. The chat, caption and Animate models are copied by the agent when a job first needs
# them (agent.py, ModelCopies); voice models are not copied at all: Voice runs on the owner's PC only.
#
# An image job that comes before its models are copied still runs, from the volume, only slower.
#
# Every file is copied under a temporary name and renamed when whole (a rename on the pod's disk is atomic),
# so nothing ever finds half a copy: ComfyUI looks in the copy before the volume (start.sh's
# extra_model_paths.yaml), so it takes each file as soon as it is there.
#
# start.sh runs this in the background on every start; what is already copied is kept.

set -euo pipefail

MODELS=${FROZEN_MODELS:-/workspace_global/frozen/models}
CACHE=${FROZEN_CACHE:-/opt/frozen-cache}

# ComfyUI's model files
comfy_files() {
  cd "$MODELS/comfyui"
  find . -type f \( -name '*.safetensors' -o -name '*.gguf' \) | sed 's|^\./||' | sort
}

stage_comfy() {
  local started copied=0 file source target size_mb free_mb
  started=$(date +%s)

  while IFS= read -r file; do
    source="$MODELS/comfyui/$file"
    target="$CACHE/comfyui/$file"
    [ -f "$target" ] && [ "$(stat -c %s "$target")" = "$(stat -c %s "$source")" ] && continue

    # A pod made with a small disk copies what fits, and keeps room for the session's media
    size_mb=$(($(stat -c %s "$source") / 1048576))
    free_mb=$(df -m --output=avail "$CACHE" | tail -1 | tr -d ' ')
    if [ $((free_mb - size_mb)) -lt 10240 ]; then
      echo "Not enough disk for comfyui/$file ($size_mb MB); it stays on the volume"
      continue
    fi

    mkdir -p "$(dirname "$target")"
    cp "$source" "$target.partial"
    mv "$target.partial" "$target"
    copied=$((copied + 1))
    echo "Copied comfyui/$file"
  done < <(comfy_files)

  echo "Copied $copied ComfyUI files in $(($(date +%s) - started)) s"
}

stage_comfy
echo "Every ComfyUI model is on the pod's disk"
