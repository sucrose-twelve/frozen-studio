#!/usr/bin/env bash
# Downloads Animate's models (Sakura MiniMax-H3, for sd-cli) from Hugging Face onto the global volume, into
# <volume>/frozen/models/video. Run by hand on a pod, from the volume's setup folder, so the worker keeps
# the pod on while it runs:
#
#   cp pod/download-video.sh /workspace_global/frozen/setup/ && bash /workspace_global/frozen/setup/download-video.sh
#
# About 42 GB. A file already there is skipped, and one cut off is resumed.
set -euo pipefail

VOLUME=${FROZEN_VOLUME:-/workspace_global/frozen}
mkdir -p "$VOLUME/models/video"
cd "$VOLUME/models/video"

get() { # <repository> <file>
  if [ -f "$2" ]; then echo "Have $2"; return; fi
  curl -fL --retry 5 -C - -o "$2.partial" "https://huggingface.co/$1/resolve/main/$2"
  mv "$2.partial" "$2"
  echo "Got $2 ($(stat -c %s "$2") bytes)"
}

get webmp3/Sakura-MiniMax-H3-GGUF minimax_h3_video_vae_fp16.safetensors
get webmp3/Sakura-MiniMax-H3-GGUF minimax_h3_audio_vae_fp32.safetensors
get webmp3/Sakura-MiniMax-H3-GGUF Sakura-MiniMax-H3-FL2VA-Pruned-Q8_0-19.94GiB.gguf
get webmp3/Sakura-MiniMax-H3-Uncensored-GGUF Sakura-MiniMax-H3-TextEncoder-Uncensored-Q4_K_M-14.05GiB.gguf
echo "Animate's models are in $VOLUME/models/video"
