"""Downloads Frozen's models from Hugging Face onto the pod's global volume.

Each file goes straight to its final place: the volume can't rename atomically (a rename is a copy there),
so there is no temporary name. A file whose size already matches the repository's is skipped, and one that
doesn't is downloaded again, so running this again resumes where it stopped.

    python3 download.py [--only NAME ...]

A gated repository (LTX 2.5) needs a Hugging Face token: HF_TOKEN in the environment, or the file
`huggingface-cli login` writes. Without one it is skipped with a note, and everything else still downloads.

Standard library only, so it runs on the pod's system Python.
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

MODELS_ROOT = Path(os.environ.get("FROZEN_MODELS", "/workspace_global/frozen/models"))

# name -> (repository, files: list of (path in the repository or None for all of it, folder under MODELS_ROOT))
MODELS = {
    "qwen-image": (
        "Comfy-Org/Qwen-Image-2.1",
        [
            ("qwen_image_2.1_bf16.safetensors", "comfyui/diffusion_models"),
            ("qwen3vl_8b_bf16.safetensors", "comfyui/text_encoders"),
            ("qwen_image_2.1_vae_bf16.safetensors", "comfyui/vae"),
        ],
    ),
    "moss-image": (
        "Comfy-Org/MOSS-Image",
        [
            ("moss_image_sft_bf16.safetensors", "comfyui/diffusion_models"),
            ("qwen3.5_9b_bf16.safetensors", "comfyui/text_encoders"),
            ("flux2-vae.safetensors", "comfyui/vae"),
            ("moss_image_edit_lora_rank_64_bf16.safetensors", "comfyui/loras"),
        ],
    ),
    "ltx-2.5": (
        "Lightricks/LTX-2.5",
        [
            ("ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors", "comfyui/diffusion_models"),
            ("gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors", "comfyui/text_encoders"),
            ("ltx-2.5-video-vae-bf16.safetensors", "comfyui/vae"),
            ("ltx-2.5-audio-vae-bf16.safetensors", "comfyui/vae"),
            ("ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors", "comfyui/latent_upscale_models"),
        ],
    ),
    "birefnet": (
        "Comfy-Org/BiRefNet",
        [("birefnet.safetensors", "comfyui/background_removal")],
    ),
    "chat": (
        "mradermacher/Huihui-Qwen3.8-27B-abliterated-i1-GGUF",
        [("Huihui-Qwen3.8-27B-abliterated.i1-Q6_K.gguf", "chat")],
    ),
    "caption": (
        "huihui-ai/Huihui-Qwen3-VL-8B-Instruct-abliterated",
        [(None, "caption/Huihui-Qwen3-VL-8B-Instruct-abliterated")],
    ),
    "voice": (
        "openbmb/VoxCPM2",
        [(None, "tts/VoxCPM2")],
    ),
    "voice-clone": (
        "Qwen/Qwen3-TTS-12Hz-1.7B-Base",
        [(None, "tts/Qwen3-TTS-12Hz-1.7B-Base")],
    ),
}

CHUNK = 8 * 1024 * 1024
RETRIES = 5


def read_token():
    token = os.environ.get("HF_TOKEN")
    if token:
        return token.strip()
    stored = Path.home() / ".cache/huggingface/token"
    return stored.read_text().strip() if stored.exists() else None


def open_url(url, token):
    request = urllib.request.Request(url, headers={"User-Agent": "frozen-downloader"})
    if token:
        # Hugging Face only: a download redirects to a signed storage URL, which refuses a second credential
        request.add_unredirected_header("Authorization", f"Bearer {token}")
    return urllib.request.urlopen(request, timeout=60)


def list_files(repository, token):
    """Every file in the repository with its size, by path."""
    url = f"https://huggingface.co/api/models/{repository}/tree/main?recursive=1"
    with open_url(url, token) as response:
        entries = json.load(response)
    return {entry["path"]: entry["size"] for entry in entries if entry["type"] == "file"}


def download(repository, path, size, target, token):
    if target.exists() and target.stat().st_size == size:
        print(f"  have {target.name}", flush=True)
        return

    target.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://huggingface.co/{repository}/resolve/main/{path}"
    for attempt in range(1, RETRIES + 1):
        started = time.monotonic()
        try:
            with open_url(url, token) as response, open(target, "wb") as out:
                written = 0
                last_report = started
                while chunk := response.read(CHUNK):
                    out.write(chunk)
                    written += len(chunk)
                    now = time.monotonic()
                    if now - last_report > 30:
                        last_report = now
                        rate = written / (now - started) / 1e6
                        print(f"  {target.name}: {written / 1e9:.1f}/{size / 1e9:.1f} GB, {rate:.0f} MB/s", flush=True)
            if target.stat().st_size == size:
                seconds = time.monotonic() - started
                print(f"  got {target.name} ({size / 1e9:.2f} GB in {seconds:.0f} s)", flush=True)
                return
            raise OSError(f"got {target.stat().st_size} bytes of {size}")
        except (OSError, urllib.error.URLError) as error:
            print(f"  {target.name}: attempt {attempt} failed: {error}", flush=True)
            time.sleep(10 * attempt)
    raise RuntimeError(f"{target.name} didn't download")


def fetch(name, token):
    repository, files = MODELS[name]
    print(f"{name} ({repository})", flush=True)
    try:
        listed = list_files(repository, token)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            print(f"  skipped: {repository} needs a Hugging Face token with its license accepted", flush=True)
            return False
        raise

    for wanted, folder in files:
        if wanted is None:
            # The whole repository, but not Git's own files
            picked = {path: size for path, size in listed.items() if not path.startswith(".git")}
            for path, size in picked.items():
                download(repository, path, size, MODELS_ROOT / folder / path, token)
            continue

        # By file name, wherever the repository keeps it (Comfy-Org repos nest them in folders)
        matches = [path for path in listed if path.split("/")[-1] == wanted]
        if not matches:
            raise RuntimeError(f"{wanted} isn't in {repository}")
        path = matches[0]
        download(repository, path, listed[path], MODELS_ROOT / folder / wanted, token)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", nargs="+", choices=sorted(MODELS), help="Download these and nothing else")
    args = parser.parse_args()

    token = read_token()
    failed = []
    skipped = []
    for name in args.only or MODELS:
        try:
            if not fetch(name, token):
                skipped.append(name)
        except Exception as error:  # one model failing must not stop the others
            print(f"  failed: {error}", flush=True)
            failed.append(name)

    print(f"Done. Skipped: {', '.join(skipped) or 'none'}. Failed: {', '.join(failed) or 'none'}.", flush=True)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
