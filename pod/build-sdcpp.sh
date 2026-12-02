#!/usr/bin/env bash
# Builds stable-diffusion.cpp's sd-cli with CUDA (Ampere and Ada, the pod's 48 GB cards) onto the global
# volume, for Animate on MiniMax-H3. Run by hand on a pod, from the volume's setup folder, so the worker
# keeps the pod on while it runs (the agent's isSettingUp):
#
#   cp pod/build-sdcpp.sh /workspace_global/frozen/setup/ && bash /workspace_global/frozen/setup/build-sdcpp.sh
#
# It builds on the pod's own disk (fast) and copies sd-cli and its libraries to <volume>/frozen/sdcpp.
set -euo pipefail

TAG=${SDCPP_TAG:-master-1171-f93d45b}
VOLUME=${FROZEN_VOLUME:-/workspace_global/frozen}
SRC=/root/sdcpp-src
export PATH=/usr/local/cuda/bin:$PATH

rm -rf "$SRC"
git clone --recursive --depth 1 --branch "$TAG" https://github.com/leejet/stable-diffusion.cpp "$SRC"
cd "$SRC"
cmake -S . -B build -DSD_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES="86;89" -DCMAKE_BUILD_TYPE=Release
# nproc says 128 on a pod; the cgroup quota is what it may really use
JOBS=$(awk '{ if ($1 == "max") print 16; else print int($1 / $2) }' /sys/fs/cgroup/cpu.max 2>/dev/null || echo 16)
cmake --build build --config Release --parallel "$JOBS"

mkdir -p "$VOLUME/sdcpp.partial"
cp build/bin/sd-cli "$VOLUME/sdcpp.partial/"
find build -name "*.so*" -exec cp -a {} "$VOLUME/sdcpp.partial/" \;
rm -rf "$VOLUME/sdcpp"
mv "$VOLUME/sdcpp.partial" "$VOLUME/sdcpp"
LD_LIBRARY_PATH="$VOLUME/sdcpp" "$VOLUME/sdcpp/sd-cli" --version
echo "sd-cli $TAG is in $VOLUME/sdcpp"
