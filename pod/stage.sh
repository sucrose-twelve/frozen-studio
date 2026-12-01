#!/usr/bin/env bash
# Copies the voice and caption models from the global volume to the pod's own disk.
#
# The volume reads a file end to end quickly (about 350 MB/s), but the scattered reads of a PyTorch model
# load slowly: VoxCPM2 took 110 s to load from it, against 15 s to copy. The agent starts a service on the
# copy once it is whole (its .complete marker), and on the volume until then. Chat models stay where they
# are: llama-server reads its GGUF in order, about as fast as the copy would be.
#
# start.sh runs this in the background on every start; a copy already made is kept.

set -euo pipefail

MODELS=${FROZEN_MODELS:-/workspace_global/frozen/models}
CACHE=${FROZEN_CACHE:-/opt/frozen-cache}

# The voice first: it is the smaller one, and the one a chat's spoken replies wait for
for kind in tts caption; do
  [ -f "$CACHE/$kind/.complete" ] && continue
  [ -d "$MODELS/$kind" ] || continue

  started=$(date +%s)
  rm -rf "${CACHE:?}/$kind"
  mkdir -p "$CACHE/$kind"
  cp -r "$MODELS/$kind/." "$CACHE/$kind/"
  touch "$CACHE/$kind/.complete"
  echo "Copied the $kind models in $(($(date +%s) - started)) s"
done
