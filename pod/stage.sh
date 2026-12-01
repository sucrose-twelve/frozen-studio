#!/usr/bin/env bash
# Copies the models from the global volume to the pod's own disk.
#
# The volume reads a file end to end quickly (about 350 MB/s with cp), but the reads a model load makes are
# small and many, and each costs a round trip: VoxCPM2 took 110 s to load from it, ComfyUI read an 18 GB text
# encoder at about 40 MB/s (over 5 minutes, with or without mmap). From the pod's disk the same loads take
# seconds.
#
# Everything is copied after every start, in the order it is most likely wanted (about 9 minutes in all):
#
#   1. ComfyUI's image models (and the LoRAs, VAEs, BiRefNet)   the studio's first job
#   2. the voice models                                          voice jobs and spoken chat replies
#   3. the chat models                                           replies, and translating what is spoken
#   4. the caption models
#   5. ComfyUI's video models (LTX 2.5 and its Gemma encoder)    the largest, and the least used
#
# A job that comes before its models are copied still runs, from the volume, only slower.
#
# Every model is copied under a temporary name and renamed when whole (a rename on the pod's disk is atomic),
# so nothing ever finds half a copy:
# - The voice and caption models, folder by folder: the agent starts those services on the copy once every
#   folder is there, and moves a service that started on the volume onto it once it is idle.
# - The chat models, file by file: the agent starts llama-server on the copy of its file when there is one.
#   From the volume a 22 GB model loaded in 79 s on a quiet pod, and in 141 s while the copies ran.
# - ComfyUI's models, file by file: ComfyUI looks in the copy before the volume (start.sh's
#   extra_model_paths.yaml), so it takes each file as soon as it is there.
#
# start.sh runs this in the background on every start; what is already copied is kept.

set -euo pipefail

MODELS=${FROZEN_MODELS:-/workspace_global/frozen/models}
CACHE=${FROZEN_CACHE:-/opt/frozen-cache}

# A service's model folders (tts or caption), one model at a time: each is copied under a temporary name and
# renamed when whole, so a model put on the volume later is copied on the next run too
stage_folder() {
  local kind=$1 started copied=0 model
  [ -d "$MODELS/$kind" ] || return
  started=$(date +%s)
  mkdir -p "$CACHE/$kind"

  for model in "$MODELS/$kind"/*/; do
    model=$(basename "$model")
    [ -d "$CACHE/$kind/$model" ] && continue
    rm -rf "${CACHE:?}/$kind/.$model.partial"
    cp -r "$MODELS/$kind/$model" "$CACHE/$kind/.$model.partial"
    mv "$CACHE/$kind/.$model.partial" "$CACHE/$kind/$model"
    copied=$((copied + 1))
  done
  echo "Copied $copied $kind models in $(($(date +%s) - started)) s"
}

# ComfyUI's model files, the video ones (LTX, its Gemma encoder) or all the others
comfy_files() {
  local want_video=$1
  cd "$MODELS/comfyui"
  find . -type f \( -name '*.safetensors' -o -name '*.gguf' \) | sed 's|^\./||' | sort |
    while IFS= read -r file; do
      if [[ "${file,,}" =~ ltx|gemma ]]; then is_video=1; else is_video=0; fi
      [ "$is_video" = "$want_video" ] && echo "$file"
    done
}

stage_comfy() {
  local want_video=$1 started copied=0 file source target size_mb free_mb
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
  done < <(comfy_files "$want_video")

  echo "Copied $copied ComfyUI $([ "$want_video" = 1 ] && echo video || echo image) files in $(($(date +%s) - started)) s"
}

stage_files() {
  local kind=$1 started copied=0 source target
  [ -d "$MODELS/$kind" ] || return
  started=$(date +%s)
  mkdir -p "$CACHE/$kind"

  for source in "$MODELS/$kind"/*; do
    [ -f "$source" ] || continue
    target="$CACHE/$kind/$(basename "$source")"
    [ -f "$target" ] && [ "$(stat -c %s "$target")" = "$(stat -c %s "$source")" ] && continue
    cp "$source" "$target.partial"
    mv "$target.partial" "$target"
    copied=$((copied + 1))
  done
  echo "Copied $copied $kind models in $(($(date +%s) - started)) s"
}

stage_comfy 0
stage_folder tts
stage_files chat
stage_folder caption
stage_comfy 1
echo "Every model is on the pod's disk"
