#!/usr/bin/env bash
# Copies the models from the global volume to the pod's own disk.
#
# The volume reads a file end to end quickly (about 350 MB/s with cp), but the reads a model load makes are
# small and many, and each costs a round trip: VoxCPM2 took 110 s to load from it, ComfyUI read an 18 GB text
# encoder at about 40 MB/s (over 5 minutes, with or without mmap). From the pod's disk the same loads take
# seconds.
#
# Everything is copied after every start, in the order it is most likely wanted (about 8 minutes in all):
#
#   1. ComfyUI's image models (and the LoRAs, VAEs, BiRefNet)   the studio's first job
#   2. the voice models                                          voice jobs and spoken chat replies
#   3. the caption models
#   4. ComfyUI's video models (LTX 2.5 and its Gemma encoder)    the largest, and the least used
#
# A job that comes before its models are copied still runs, from the volume, only slower.
#
# - The voice and caption models, whole folders: the agent starts those services on the copy once it is
#   whole (its .complete marker), and on the volume until then.
# - ComfyUI's models, file by file: each is copied under a temporary name and renamed when whole (a rename
#   on the pod's disk is atomic), and ComfyUI looks in the copy before the volume (start.sh's
#   extra_model_paths.yaml), so it only ever finds whole copies and takes each one as soon as it is there.
#
# Chat models stay on the volume: llama-server reads its GGUF in large blocks, 22 GB in 79 s.
#
# start.sh runs this in the background on every start; what is already copied is kept.

set -euo pipefail

MODELS=${FROZEN_MODELS:-/workspace_global/frozen/models}
CACHE=${FROZEN_CACHE:-/opt/frozen-cache}

# A whole service folder: tts or caption
stage_folder() {
  local kind=$1 started
  [ -f "$CACHE/$kind/.complete" ] && return
  [ -d "$MODELS/$kind" ] || return

  started=$(date +%s)
  rm -rf "${CACHE:?}/$kind"
  mkdir -p "$CACHE/$kind"
  cp -r "$MODELS/$kind/." "$CACHE/$kind/"
  touch "$CACHE/$kind/.complete"
  echo "Copied the $kind models in $(($(date +%s) - started)) s"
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

stage_comfy 0
stage_folder tts
stage_folder caption
stage_comfy 1
echo "Every model is on the pod's disk"
