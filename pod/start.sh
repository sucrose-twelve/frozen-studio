#!/usr/bin/env bash
# Brings Frozen's engines up on a GPU pod. Run on every start of the pod; running it again is harmless.
#
# 1. Unpacks the environments and programs setup.sh packed onto the global volume, when the pod's disk
#    doesn't have them (it is wiped whenever the pod stops).
# 2. Starts ComfyUI, with its media folders on the pod's disk. It looks for each model in the copy stage.sh
#    makes on the pod's disk first, and on the volume while that copy isn't there yet (much slower to load
#    from, see stage.sh).
# 3. Copies sd-cli (build-sdcpp.sh put it on the volume, which can't run programs) to the pod's disk.
# 4. Starts the agent (agent.py), which runs the caption and chat services and Animate's sd-cli when the
#    worker asks.
#
# The background programs get no stdin, so the SSH session that ran this can close.
#
# Everything listens on 127.0.0.1: the PC reaches it through an SSH tunnel, never through Runpod's public
# proxy, since Frozen has no sign-in.

set -euo pipefail

APP=${FROZEN_APP:-/opt/frozen-app}
RUNTIME=${FROZEN_RUNTIME:-/opt/frozen-runtime}
VOLUME=${FROZEN_VOLUME:-/workspace_global/frozen}
MEDIA=${FROZEN_MEDIA:-/opt/frozen-media}
LOGS=${FROZEN_LOGS:-/opt/frozen-logs}
CACHE=${FROZEN_CACHE:-/opt/frozen-cache}
COMFY_PORT=${COMFY_PORT:-8188}
AGENT_PORT=${AGENT_PORT:-8195}

MODELS="$VOLUME/models"

is_answering() { curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:$1$2"; }

mkdir -p "$MEDIA/input/frozen" "$MEDIA/output/frozen" "$LOGS" \
  "$MODELS/comfyui" "$MODELS/tts" "$MODELS/caption" "$MODELS/chat" "$MODELS/video"

# Animate's sd-cli, when build-sdcpp.sh has put one on the volume
SDCPP="$RUNTIME/sdcpp"
if [ -f "$VOLUME/sdcpp/sd-cli" ] && [ ! -x "$SDCPP/sd-cli" ]; then
  rm -rf "$SDCPP" && mkdir -p "$(dirname "$SDCPP")"
  cp -r "$VOLUME/sdcpp" "$SDCPP"
  chmod +x "$SDCPP/sd-cli"
fi

if [ ! -x "$RUNTIME/venv-comfy/bin/python" ]; then
  if [ ! -f "$VOLUME/runtime.ok" ]; then
    echo "No runtime on the volume yet: run setup.sh first" >&2
    exit 1
  fi
  echo "Unpacking the runtime"
  zstd -q -d -c "$VOLUME/runtime.tar.zst" | tar -C "$(dirname "$RUNTIME")" -xf -
fi

# Every model folder ComfyUI knows, laid out like ComfyUI's own models/, twice: the copy on the pod's disk,
# which ComfyUI searches first (is_default puts it at the front), and the volume
model_folders() {
  cat <<EOF
  checkpoints: checkpoints/
  clip: clip/
  clip_vision: clip_vision/
  diffusion_models: diffusion_models/
  unet: unet/
  text_encoders: text_encoders/
  vae: vae/
  loras: loras/
  upscale_models: upscale_models/
  latent_upscale_models: latent_upscale_models/
  background_removal: background_removal/
  audio_encoders: audio_encoders/
EOF
}
mkdir -p "$CACHE/comfyui"
{
  printf 'frozen_copy:\n  base_path: %s\n  is_default: true\n' "$CACHE/comfyui"
  model_folders
  printf 'frozen_volume:\n  base_path: %s\n' "$MODELS/comfyui"
  model_folders
} >"$RUNTIME/extra_model_paths.yaml"

if ! is_answering "$COMFY_PORT" /system_stats; then
  echo "Starting ComfyUI"
  (
    cd "$RUNTIME/ComfyUI"
    nohup "$RUNTIME/venv-comfy/bin/python" main.py \
      --listen 127.0.0.1 --port "$COMFY_PORT" \
      --extra-model-paths-config "$RUNTIME/extra_model_paths.yaml" \
      --input-directory "$MEDIA/input" --output-directory "$MEDIA/output" \
      --disable-auto-launch </dev/null >>"$LOGS/comfyui.log" 2>&1 &
  )
fi

if ! is_answering "$AGENT_PORT" /health; then
  echo "Starting the agent"
  # sd-cli's libraries sit beside it
  LD_LIBRARY_PATH="$SDCPP${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" nohup python3 "$APP/pod/agent.py" \
    --port "$AGENT_PORT" --runtime "$RUNTIME" --app "$APP" --models "$MODELS" --cache "$CACHE" \
    --media "$MEDIA" --logs "$LOGS" --sdcpp "$SDCPP" \
    </dev/null >>"$LOGS/agent.log" 2>&1 &
fi

# ComfyUI's models, copied to the pod's own disk in the background (stage.sh). The agent copies the others
# when a job first needs them.
if ! pgrep -f "^bash $APP/pod/stage.sh" >/dev/null; then
  FROZEN_MODELS="$MODELS" FROZEN_CACHE="$CACHE" nohup bash "$APP/pod/stage.sh" \
    </dev/null >>"$LOGS/stage.log" 2>&1 &
fi

for _ in $(seq 1 60); do
  is_answering "$AGENT_PORT" /health && break
  sleep 0.5
done
is_answering "$AGENT_PORT" /health || { echo "The agent didn't start; see $LOGS/agent.log" >&2; exit 1; }
echo "Ready. ComfyUI may still be loading; see $LOGS/comfyui.log"
