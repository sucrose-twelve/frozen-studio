"""Frozen's agent on a GPU pod.

When the engines run on a rented GPU machine (a Runpod pod) instead of the owner's PC, the worker can't start
programs or read files there itself. This small HTTP service does it for the worker, through the same SSH
tunnel that carries the engines' own ports:

    GET  /health                   {status, roots, memory, isSettingUp, staging}: the media folders here, RAM
                                   and VRAM, whether a setup script is running, and how far each model is
                                   copied to the pod's disk
    GET  /models                   what the voice, caption and chat engines can load here
    PUT  /files/<root>/<path>      writes a media file the engines will read (a reference image, a sample)
    GET  /files/<root>/<path>      reads one they wrote (an image, a voice clip)
    POST /services/<name>/start    starts voice, caption or chat, or restarts it with other options; it copies
                                   their models to the pod's disk first when they aren't there yet
    POST /services/<name>/stop     stops it, which frees its VRAM
    GET  /services/<name>          {running, copying, options, log}: the last lines it printed
    POST /video/start              runs one Animate job on sd-cli (MiniMax-H3): a video, and its frames if asked
    POST /video/stop               stops it
    GET  /video                    {running, exitCode, progress, files, log}: how the last one is doing

ComfyUI is not one of the services: like on the PC it is a separate program, started by start.sh.

It listens on 127.0.0.1 only and has no sign-in: the tunnel is the only way in. Standard library only, so it
runs on the pod's system Python before any environment is unpacked.
"""

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOTS = ("input", "output")

# A service that ignores SIGTERM this long is killed outright
STOP_GRACE_SECONDS = 10

# How many lines of a service's output are kept, to explain a start that failed
LOG_LINES = 40


# What sd-cli prints as it works, and what Animate's progress says then
VIDEO_STAGES = (
    ("loading tensors from", "Loading the models"),
    ("computing condition graph", "Reading the prompt"),
    ("sampling started", "Drawing the frames"),
    ("computing vae decode", "Decoding the frames"),
    ("audio VAE", "Making the sound"),
    ("save result video", "Saving the video"),
)

# A step counter in sd-cli's output: "|=====>   | 3/8 - 10.53it/s"
VIDEO_STEP = re.compile(r"\|\s*(\d+)/(\d+)\s+-\s+[\d.]+it/s")

# The room a copy to the pod's disk leaves free, for the session's media (stage.sh keeps the same)
COPY_RESERVE_BYTES = 10 * 1024**3


class ModelCopies:
    """Copies a model from the volume to the pod's disk the first time a job needs it.

    stage.sh copies only ComfyUI's models after every start: the image models are what the pod runs most. The
    chat, caption and Animate models are used far less, so each is copied here when a service or an Animate
    job first asks for it, and the job waits for the copy. That costs it little: the volume copies a file at
    about 350 MB/s, where a load straight from it crawls (a 22 GB chat model took 79 to 141 s), and from the
    copy the model loads in seconds, then and at every later load.

    Each model is copied under a temporary name and renamed when whole, as stage.sh does, so whatever finds it
    in the copy finds it whole, and Staging can tell how far it is. A model two callers want at once is
    copied once. One that doesn't fit on the disk stays on the volume, and loads from there.
    """

    def __init__(self, models, cache):
        self.models = models
        self.cache = cache
        self.lock = threading.Lock()
        self.model_locks = {}
        self.active = set()

    def is_copied(self, kind, name):
        source = self.models / kind / name
        copy = self.cache / kind / name
        if source.is_dir():
            return copy.is_dir()
        return copy.is_file() and source.is_file() and copy.stat().st_size == source.stat().st_size

    def is_copying(self, kind, name):
        return (kind, name) in self.active

    def copy(self, kind, name):
        """Copies a model file or folder (`name` in the volume's `kind` folder) unless it is there already.

        Blocks until it is done. Raises OSError when the copy fails; the model then loads from the volume.
        """
        with self.lock:
            model_lock = self.model_locks.setdefault((kind, name), threading.Lock())
        with model_lock:
            if self.is_copied(kind, name):
                return

            source = self.models / kind / name
            copy = self.cache / kind / name
            is_folder = source.is_dir()
            size = folder_size(source) if is_folder else source.stat().st_size
            copy.parent.mkdir(parents=True, exist_ok=True)
            if shutil.disk_usage(copy.parent).free - size < COPY_RESERVE_BYTES:
                print(f"Not enough disk for {kind}/{name} ({size // 1024**2} MB); it stays on the volume", flush=True)
                return

            started = time.monotonic()
            self.active.add((kind, name))
            try:
                # The names Staging looks for while a copy is under way
                if is_folder:
                    partial = copy.parent / f".{copy.name}.partial"
                    shutil.rmtree(partial, ignore_errors=True)
                    shutil.copytree(source, partial)
                else:
                    partial = copy.with_name(copy.name + ".partial")
                    shutil.copyfile(source, partial)
                partial.replace(copy)
            finally:
                self.active.discard((kind, name))
            print(f"Copied {kind}/{name} in {time.monotonic() - started:.0f} s", flush=True)


class VideoRun:
    """One Animate job on sd-cli at a time: started on request, watched through /video, stopped on request.

    sd-cli loads its models for every run and holds nothing between runs, so there is no service to keep up.
    It writes an MP4 with sound (through FFmpeg); the frames, when asked for, are cut from it afterwards.

    A run whose models aren't on the pod's disk yet copies them there first (ModelCopies), in the background:
    the run counts as running meanwhile, and its progress says so.
    """

    def __init__(self, build_command, models_of, copies, log_dir):
        self.build_command = build_command
        self.models_of = models_of
        self.copies = copies
        self.log_path = log_dir / "video.log"
        self.process = None
        self.is_copying = False
        # Moves on with every start and stop, so a copy that ends after either doesn't start sd-cli
        self.generation = 0
        self.exit_code = None
        self.progress = {"label": "Starting", "value": 0, "max": 0}
        self.files = []
        self.log = deque(maxlen=LOG_LINES)
        self.lock = threading.Lock()

    def is_running(self):
        return self.is_copying or (self.process is not None and self.process.poll() is None)

    def start(self, options):
        """Raises ValueError when the options are refused (a model that isn't here, a path outside the media)."""
        with self.lock:
            if self.is_running():
                raise ValueError("A video is already being made")

            # Refused now, not after the copy
            self.build_command(options)
            self.generation += 1
            self.exit_code = None
            self.files = []
            self.log.clear()
            missing = [("video", name) for name in self.models_of(options) if not self.copies.is_copied("video", name)]
            if not missing:
                self._launch_locked(options)
                return

            self.is_copying = True
            self.progress = {"label": "Copying the models to the pod's disk", "value": 0, "max": len(missing)}
            threading.Thread(
                target=self._copy_then_launch, args=(self.generation, options, missing), daemon=True
            ).start()

    def _copy_then_launch(self, generation, options, missing):
        for index, (kind, name) in enumerate(missing):
            with self.lock:
                if generation != self.generation:
                    return
                self.progress = {"label": "Copying the models to the pod's disk", "value": index, "max": len(missing)}
            try:
                self.copies.copy(kind, name)
            except OSError as error:
                self.log.append(f"Couldn't copy {kind}/{name}, so it loads from the volume: {error}")

        with self.lock:
            if generation != self.generation:
                return
            self.is_copying = False
            try:
                self._launch_locked(options)
            except (OSError, ValueError) as error:
                self.log.append(f"sd-cli couldn't start: {error}")
                self.exit_code = -1

    def _launch_locked(self, options):
        # Built again: it names the copies the models now have
        command, video, frames = self.build_command(options)
        video.parent.mkdir(parents=True, exist_ok=True)
        self.progress = {"label": "Starting", "value": 0, "max": 0}
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        threading.Thread(target=self._watch, args=(self.process, video, frames), daemon=True).start()

    def stop(self):
        with self.lock:
            if self.is_copying:
                # The copy left half done is finished by the next run that wants it
                self.generation += 1
                self.is_copying = False
                self.exit_code = -signal.SIGKILL
                return
            process = self.process
            if process is None or process.poll() is not None:
                return
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def _watch(self, process, video, frames):
        with open(self.log_path, "a", encoding="utf-8") as log_file:
            pending = b""
            while chunk := process.stdout.read1(4096):
                pending += chunk
                # Its step counters redraw one line with \r; every redraw is news
                *lines, pending = re.split(rb"[\r\n]", pending)
                for raw in lines:
                    line = raw.decode("utf-8", errors="replace").strip()
                    if line:
                        self._read_line(line, log_file)
            code = process.wait()

        if code == 0 and frames is not None:
            self.progress = {"label": "Saving the frames", "value": 0, "max": 0}
            frames.mkdir(parents=True, exist_ok=True)
            code = subprocess.run(
                ["ffmpeg", "-v", "error", "-y", "-i", str(video), str(frames / "frame_%05d.png")],
                stdin=subprocess.DEVNULL,
                capture_output=True,
            ).returncode
        if code == 0:
            self.files = [video, *(sorted(frames.glob("frame_*.png")) if frames is not None else [])]
        self.exit_code = code

    def _read_line(self, line, log_file):
        step = VIDEO_STEP.search(line)
        if step:
            # Model loads count tensors with the same bar; only sampling's steps are worth showing
            if self.progress["label"] == "Drawing the frames":
                self.progress = {**self.progress, "value": int(step[1]), "max": int(step[2])}
            return

        self.log.append(line)
        log_file.write(line + "\n")
        log_file.flush()
        for marker, label in VIDEO_STAGES:
            if marker in line:
                self.progress = {"label": label, "value": 0, "max": 0}
                break

    def describe(self, roots):
        output = roots["output"]
        return {
            "running": self.is_running(),
            "exitCode": self.exit_code,
            "progress": self.progress,
            # Relative to the output folder, as /files/output/... serves them
            "files": [str(path.relative_to(output)) for path in self.files],
            "log": list(self.log),
        }


class Service:
    """One engine process the agent owns: started on request, restarted when the options change.

    The models it will load (`models_of`) are copied to the pod's disk first when they aren't there yet
    (ModelCopies). That runs in the background and the process starts when it is done, so a start answers at
    once; `copying` in `describe` tells the worker to keep waiting.
    """

    def __init__(self, name, build_command, log_dir, copies, models_of=lambda options: []):
        self.name = name
        self.build_command = build_command
        self.copies = copies
        self.models_of = models_of
        self.log_path = log_dir / f"{name}.log"
        self.process = None
        self.options = None
        self.is_copying = False
        # Moves on with every start and stop, so a copy that ends after either doesn't start the process
        self.generation = 0
        self.log = deque(maxlen=LOG_LINES)
        self.lock = threading.Lock()

    def is_running(self):
        return self.process is not None and self.process.poll() is None

    def start(self, options):
        """Starts the service with `options`, unless it already runs, or is getting ready to, with exactly those.

        Raises ValueError when the options are refused (an unknown model, say).
        """
        with self.lock:
            if self.options == options and (self.is_copying or self.is_running()):
                return "running"

            # Refused now, not after the copy
            self.build_command(options)
            self._stop_locked()
            self.log.clear()
            self.options = options
            missing = [model for model in self.models_of(options) if not self.copies.is_copied(*model)]
            if not missing:
                self._launch_locked()
                return "started"

            self.is_copying = True
            threading.Thread(target=self._copy_then_launch, args=(self.generation, missing), daemon=True).start()
            return "copying"

    def _copy_then_launch(self, generation, missing):
        for kind, name in missing:
            if generation != self.generation:
                return
            self.log.append(f"Copying {kind}/{name} to the pod's disk")
            try:
                self.copies.copy(kind, name)
            except OSError as error:
                self.log.append(f"Couldn't copy {kind}/{name}, so it loads from the volume: {error}")

        with self.lock:
            if generation != self.generation:
                return
            self.is_copying = False
            try:
                self._launch_locked()
            except (OSError, ValueError) as error:
                self.options = None
                self.log.append(f"The {self.name} engine couldn't start: {error}")

    def _launch_locked(self):
        # Built again after a copy: it names the copy the model now has
        command = self.build_command(self.options)
        log_file = open(self.log_path, "a", encoding="utf-8")
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            env={**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"},
            # Its own process group, so stopping it takes whatever it started too
            start_new_session=True,
        )
        threading.Thread(target=self._read_output, args=(self.process, log_file), daemon=True).start()

    def stop(self):
        with self.lock:
            self._stop_locked()

    def _stop_locked(self):
        process = self.process
        self.process = None
        self.options = None
        self.is_copying = False
        self.generation += 1
        if process is None or process.poll() is not None:
            return

        try:
            os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=STOP_GRACE_SECONDS)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
        except ProcessLookupError:
            pass

    def _read_output(self, process, log_file):
        with log_file:
            for raw in process.stdout:
                line = raw.decode("utf-8", errors="replace").rstrip()
                if not line:
                    continue
                self.log.append(line)
                log_file.write(line + "\n")
                log_file.flush()

    def describe(self):
        return {
            "running": self.is_running(),
            "copying": self.is_copying,
            "options": self.options,
            "log": list(self.log),
        }


# The model folders copied to the pod's disk, by what they are for: comfyui by stage.sh after every start (a
# file in comfyui/background_removal is Cutout's), the others by ModelCopies when a job first needs them
STAGED_KINDS = ("comfyui", "chat", "caption", "video")

# How often the list of models on the volume is read again: listing it is slow, and it changes rarely
VOLUME_LIST_SECONDS = 300


def is_process_running(marker):
    """Whether a process with `marker` in its command line is running."""
    needle = marker.encode()
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            if needle in (entry / "cmdline").read_bytes():
                return True
        except OSError:
            continue
    return False


class Staging:
    """How far each model is copied from the volume to the pod's disk, for the header's pod popover.

    The volume is listed in the background every few minutes (slow, and rarely changes); the copies on the
    pod's disk are looked at on every ask (cheap). Each model is:

    - `ready`: whole on the pod's disk, so it loads fast
    - `copying`: being copied now (by stage.sh or ModelCopies), `copied` bytes so far
    - `waiting`: one of ComfyUI's, and stage.sh is running and will get to it
    - `volume`: not on the pod's disk: a chat, caption or Animate model no job has needed yet, or one that
      didn't fit
    """

    def __init__(self, models, cache, copies):
        self.models = models
        self.cache = cache
        self.copies = copies
        self.volume = []
        threading.Thread(target=self._list_volume, daemon=True).start()

    def _list_volume(self):
        while True:
            found = []
            for kind in STAGED_KINDS:
                folder = self.models / kind
                if not folder.is_dir():
                    continue
                if kind == "caption":
                    for model in sorted(entry for entry in folder.iterdir() if entry.is_dir()):
                        size = sum(path.stat().st_size for path in model.rglob("*") if path.is_file())
                        found.append({"kind": kind, "path": model.name, "size": size, "isFolder": True})
                    continue
                pattern = "**/*" if kind == "comfyui" else "*"
                for path in sorted(folder.glob(pattern)):
                    if path.is_file() and path.suffix in (".safetensors", ".gguf"):
                        relative = path.relative_to(folder).as_posix()
                        found.append({"kind": kind, "path": relative, "size": path.stat().st_size, "isFolder": False})
            self.volume = found
            time.sleep(VOLUME_LIST_SECONDS)

    def snapshot(self):
        is_staging = is_process_running("pod/stage.sh")
        items = []
        for model in self.volume:
            copy = self.cache / model["kind"] / model["path"]
            if model["isFolder"]:
                partial = copy.parent / f".{copy.name}.partial"
                is_ready = copy.is_dir()
                copied = folder_size(partial) if partial.is_dir() else None
            else:
                partial = copy.with_name(copy.name + ".partial")
                is_ready = copy.is_file() and copy.stat().st_size == model["size"]
                copied = partial.stat().st_size if partial.is_file() else None

            if model["kind"] == "comfyui":
                is_copying = is_staging
            else:
                is_copying = self.copies.is_copying(model["kind"], model["path"])
            if is_ready:
                state = "ready"
            elif copied is not None and is_copying:
                state = "copying"
            elif is_staging and model["kind"] == "comfyui":
                state = "waiting"
            else:
                state = "volume"
            items.append(
                {
                    "kind": model["kind"],
                    "path": model["path"],
                    "size": model["size"],
                    "state": state,
                    "copied": copied if state == "copying" else None,
                }
            )
        return items


def folder_size(folder):
    total = 0
    for path in folder.rglob("*"):
        try:
            if path.is_file():
                total += path.stat().st_size
        except OSError:
            continue
    return total


def is_setting_up(setup_dir):
    """Whether a script from the setup folder on the volume is running: a build or a download started by hand
    (`bash <volume>/frozen/setup/<script>.sh`). The worker keeps the pod on meanwhile, so it doesn't shut
    down half way for being idle."""
    return is_process_running(f"{setup_dir}/")


def read_ram():
    """The container's RAM, used and total, in bytes.

    The container's own limit when cgroups give one (v2, then v1). Without one, /proc/meminfo, which on a pod
    is the whole host's memory.

    A cgroup's usage counts the page cache, which stage.sh's copies fill to the brim (48 of 50 GB, with 0.6
    GB in programs). Its inactive part is given back the moment a program needs it, so it is left out, as
    `docker stats` does.
    """
    limits = [
        ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory.stat", "inactive_file"),
        (
            "/sys/fs/cgroup/memory/memory.limit_in_bytes",
            "/sys/fs/cgroup/memory/memory.usage_in_bytes",
            "/sys/fs/cgroup/memory/memory.stat",
            "total_inactive_file",
        ),
    ]
    for limit_file, usage_file, stat_file, inactive_key in limits:
        try:
            limit = Path(limit_file).read_text().strip()
            usage = int(Path(usage_file).read_text().strip())
            stats = dict(line.split() for line in Path(stat_file).read_text().splitlines() if line.strip())
        except (OSError, ValueError):
            continue
        # "max", or a v1 limit near 2^63: no limit was set
        if limit.isdigit() and int(limit) < 2**60:
            inactive = int(stats.get(inactive_key, 0))
            return {"used": max(usage - inactive, 0), "total": int(limit)}

    info = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, _, value = line.partition(":")
        info[key] = int(value.split()[0]) * 1024
    return {"used": info["MemTotal"] - info["MemAvailable"], "total": info["MemTotal"]}


def read_vram():
    """The first GPU's memory, used and total, in bytes, or None without nvidia-smi."""
    try:
        output = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        ).stdout
        used, total = (int(value.strip()) * 1024**2 for value in output.splitlines()[0].split(","))
        return {"used": used, "total": total}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def list_folders(root):
    """The folders in `root`, each with the names directly inside it."""
    if not root.is_dir():
        return []
    return [
        {"name": entry.name, "files": sorted(child.name for child in entry.iterdir())}
        for entry in sorted(root.iterdir())
        if entry.is_dir()
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8195)
    parser.add_argument("--runtime", type=Path, required=True, help="The unpacked environments and programs")
    parser.add_argument("--app", type=Path, required=True, help="Frozen's service scripts, copied from the PC")
    parser.add_argument("--models", type=Path, required=True, help="The model folders, on the global volume")
    parser.add_argument(
        "--cache", type=Path, required=True, help="Copies of the models on the pod's disk, by the volume's folders"
    )
    parser.add_argument("--media", type=Path, required=True, help="Holds input/ and output/, as ComfyUI sees them")
    parser.add_argument("--logs", type=Path, required=True)
    parser.add_argument("--sdcpp", type=Path, help="sd-cli and its libraries, on the pod's disk")
    args = parser.parse_args()

    roots = {root: (args.media / root).resolve() for root in ROOTS}
    # Beside the models on the volume: scripts run by hand to set the pod up (is_setting_up)
    setup_dir = args.models.parent / "setup"
    copies = ModelCopies(args.models, args.cache)
    staging = Staging(args.models, args.cache, copies)
    for folder in [*roots.values(), args.logs]:
        folder.mkdir(parents=True, exist_ok=True)

    tts_python = args.runtime / "venv-tts/bin/python"
    caption_python = args.runtime / "venv-caption/bin/python"
    llama_server = args.runtime / "llama.cpp/bin/llama-server"
    tts_script = args.app / "tts/server.py"
    caption_script = args.app / "caption/server.py"
    chat_models = args.models / "chat"
    video_models = args.models / "video"
    sd_cli = args.sdcpp / "sd-cli" if args.sdcpp else None

    def models_roots(kind):
        """The --models-root arguments of a Python service: the copy on the pod's disk first (ModelCopies puts
        each model folder there whole, and it loads far faster from there), then the volume."""
        return ["--models-root", str(args.cache / kind), "--models-root", str(args.models / kind)]

    def port_of(options):
        port = options.get("port")
        if not isinstance(port, int) or not 1024 <= port <= 65535:
            raise ValueError("A port between 1024 and 65535 is needed")
        return port

    def voice_command(options):
        device = options.get("device", "cuda")
        if device not in ("cuda", "cpu"):
            raise ValueError(f"Unknown device: {device}")
        return [
            str(tts_python), str(tts_script),
            "--port", str(port_of(options)),
            *models_roots("tts"),
            "--output-root", str(roots["output"] / "frozen"),
            "--input-root", str(roots["input"] / "frozen"),
            "--device", device,
        ]

    def caption_command(options):
        return [
            str(caption_python), str(caption_script),
            "--port", str(port_of(options)),
            *models_roots("caption"),
            "--image-root", str(roots["input"] / "frozen"),
            "--image-root", str(roots["output"] / "frozen"),
        ]

    def chat_command(options):
        model = options.get("model")
        context = options.get("context")
        # A bare file name in the chat folder, nothing that could point elsewhere
        if not isinstance(model, str) or Path(model).name != model or not (chat_models / model).is_file():
            raise ValueError(f"The chat model {model} isn't on the pod")
        if not isinstance(context, int) or context < 512:
            raise ValueError("A context of at least 512 tokens is needed")
        # The copy on the pod's disk when there is one (ModelCopies renames each file into place when whole)
        copy = args.cache / "chat" / model
        # The same settings the worker runs it with on the PC (worker/llama.ts)
        return [
            str(llama_server),
            "--model", str(copy if copy.is_file() else chat_models / model),
            "--n-gpu-layers", "99",
            "--ctx-size", str(context),
            "--flash-attn", "on",
            "--parallel", "1",
            "--no-webui",
            "--host", "127.0.0.1",
            "--port", str(port_of(options)),
        ]

    def video_model(name):
        """A file in the video folder, by its bare name: the copy on the pod's disk when there is one."""
        if not isinstance(name, str) or Path(name).name != name or not (video_models / name).is_file():
            raise ValueError(f"The video model {name} isn't on the pod")
        copy = args.cache / "video" / name
        return str(copy if copy.is_file() else video_models / name)

    def whole_number(options, key, low, high):
        value = options.get(key)
        if not isinstance(value, int) or not low <= value <= high:
            raise ValueError(f"{key} must be a whole number from {low} to {high}")
        return value

    def video_command(options):
        """sd-cli's arguments for one Animate job, and where its video and frames go.

        The output is the job's folder under output/frozen, named by the worker; a start image is a media file
        the worker sent before (a path under one of the media roots, like /files takes).
        """
        if sd_cli is None or not sd_cli.exists():
            raise ValueError("sd-cli isn't on this pod")
        job = options.get("job")
        if not isinstance(job, str) or not re.fullmatch(r"[0-9a-f-]{36}", job):
            raise ValueError("A job id is needed")
        prompt = options.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip():
            raise ValueError("A prompt is needed")

        folder = roots["output"] / "frozen" / job
        video = folder / "video.mp4"
        frames = folder / "frames" if options.get("saveFrames") is True else None
        command = [
            str(sd_cli), "-M", "vid_gen",
            "--diffusion-model", video_model(options.get("model")),
            "--llm", video_model(options.get("textEncoder")),
            "--vae", video_model(options.get("vae")),
            "-p", prompt,
            "--cfg-scale", "1.0",
            "--steps", str(whole_number(options, "steps", 1, 50)),
            "-W", str(whole_number(options, "width", 64, 2048)),
            "-H", str(whole_number(options, "height", 64, 2048)),
            "--video-frames", str(whole_number(options, "frames", 1, 1000)),
            "--fps", str(whole_number(options, "fps", 1, 60)),
            "-s", str(whole_number(options, "seed", 0, 2**48)),
            "--flash-attn", "on",
            "--rng", "cpu",
            "-o", str(video),
        ]
        if options.get("audioVae"):
            command += ["--audio-vae", video_model(options.get("audioVae"))]
        start_image = options.get("startImage")
        if start_image is not None:
            match = re.fullmatch(r"(\w+)/(.+)", start_image) if isinstance(start_image, str) else None
            image = media_file(match[1], match[2]) if match else None
            if image is None or not image.is_file():
                raise ValueError("The start image isn't on the pod")
            command += ["-i", str(image)]
        return command, video, frames

    def video_models_of(options):
        """The files an Animate job loads, as `video_command` checked them."""
        names = [options.get("model"), options.get("textEncoder"), options.get("vae")]
        if options.get("audioVae"):
            names.append(options.get("audioVae"))
        return names

    def caption_models_of(_options):
        """Every captioning model: the service is started once, and a request names which it loads."""
        folder = args.models / "caption"
        if not folder.is_dir():
            return []
        return [("caption", entry.name) for entry in sorted(folder.iterdir()) if entry.is_dir()]

    video_run = VideoRun(video_command, video_models_of, copies, args.logs)

    services = {
        # Voice runs on the owner's PC; on the pod it loads from the volume
        "voice": Service("voice", voice_command, args.logs, copies),
        "caption": Service("caption", caption_command, args.logs, copies, caption_models_of),
        "chat": Service("chat", chat_command, args.logs, copies, lambda options: [("chat", options["model"])]),
    }

    def installed_models():
        is_voice_installed = tts_python.exists() and tts_script.exists()
        is_caption_installed = caption_python.exists() and caption_script.exists()
        is_chat_installed = llama_server.exists() and chat_models.is_dir()
        return {
            "voice": list_folders(args.models / "tts") if is_voice_installed else [],
            "caption": list_folders(args.models / "caption") if is_caption_installed else [],
            "chat": sorted(entry.name for entry in chat_models.iterdir() if entry.is_file())
            if is_chat_installed
            else [],
            "video": sorted(entry.name for entry in video_models.iterdir() if entry.is_file())
            if sd_cli is not None and sd_cli.exists() and video_models.is_dir()
            else [],
        }

    def media_file(root, relative):
        """The file a /files route names, or None when the path would leave its root."""
        if root not in roots or not relative or "\\" in relative:
            return None
        parts = relative.split("/")
        if any(part in ("", ".", "..") for part in parts):
            return None
        resolved = (roots[root] / relative).resolve()
        return resolved if resolved.is_relative_to(roots[root]) else None

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format, *values):
            # Every file and health request would be logged; errors are answered, not printed
            pass

        def answer(self, status, body):
            data = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def read_body(self):
            length = int(self.headers.get("Content-Length") or 0)
            return self.rfile.read(length) if length else b""

        def do_GET(self):
            path = self.path.split("?")[0]

            if path == "/health":
                return self.answer(
                    200,
                    {
                        "status": "ok",
                        "roots": {root: str(folder) for root, folder in roots.items()},
                        "memory": {"ram": read_ram(), "vram": read_vram()},
                        "isSettingUp": is_setting_up(setup_dir),
                        "staging": staging.snapshot(),
                    },
                )
            if path == "/models":
                return self.answer(200, installed_models())

            if path == "/video":
                return self.answer(200, video_run.describe(roots))

            match = re.fullmatch(r"/services/(\w+)", path)
            if match and match[1] in services:
                return self.answer(200, services[match[1]].describe())

            if not self.send_file(path, with_body=True):
                self.answer(404, {"message": "Not found"})

        def do_HEAD(self):
            # Whether the pod already has a file, and its size, so the worker can skip sending it again
            if not self.send_file(self.path.split("?")[0], with_body=False):
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

        def send_file(self, path, with_body):
            """Answers a /files route. Returns False for any other path."""
            match = re.fullmatch(r"/files/(\w+)/(.+)", path)
            if not match:
                return False

            file = media_file(match[1], unquote(match[2]))
            if file is None or not file.is_file():
                status = 400 if file is None else 404
                if with_body:
                    message = "That path leaves the media folders" if file is None else f"Not on the pod: {match[2]}"
                    self.answer(status, {"message": message})
                else:
                    self.send_response(status)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                return True

            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(file.stat().st_size))
            self.end_headers()
            if with_body:
                with open(file, "rb") as source:
                    shutil.copyfileobj(source, self.wfile)
            return True

        def do_PUT(self):
            match = re.fullmatch(r"/files/(\w+)/(.+)", self.path.split("?")[0])
            file = media_file(match[1], unquote(match[2])) if match else None
            if file is None:
                return self.answer(400, {"message": "That path leaves the media folders"})

            data = self.read_body()
            file.parent.mkdir(parents=True, exist_ok=True)
            # Written beside it and renamed, so an engine never reads half a file
            partial = file.with_name(f".{file.name}.partial")
            partial.write_bytes(data)
            partial.replace(file)
            self.answer(200, {"size": len(data)})

        def do_POST(self):
            path = self.path.split("?")[0]
            if path == "/video/stop":
                video_run.stop()
                return self.answer(200, {"status": "stopped"})
            if path == "/video/start":
                try:
                    options = json.loads(self.read_body() or b"{}")
                    if not isinstance(options, dict):
                        raise ValueError("The options must be an object")
                    video_run.start(options)
                except (ValueError, json.JSONDecodeError) as error:
                    return self.answer(400, {"message": str(error)})
                except OSError as error:
                    return self.answer(500, {"message": f"sd-cli couldn't start: {error}"})
                return self.answer(200, {"status": "started"})

            match = re.fullmatch(r"/services/(\w+)/(start|stop)", path)
            if not match or match[1] not in services:
                return self.answer(404, {"message": "Not found"})

            service = services[match[1]]
            body = self.read_body()
            if match[2] == "stop":
                service.stop()
                return self.answer(200, {"status": "stopped"})

            try:
                options = json.loads(body or b"{}")
                if not isinstance(options, dict):
                    raise ValueError("The options must be an object")
                status = service.start(options)
            except (ValueError, json.JSONDecodeError) as error:
                return self.answer(400, {"message": str(error)})
            except OSError as error:
                return self.answer(500, {"message": f"The {service.name} engine couldn't start: {error}"})
            self.answer(200, {"status": status})

    def stop_all(*_):
        video_run.stop()
        for service in services.values():
            service.stop()
        os._exit(0)

    signal.signal(signal.SIGTERM, stop_all)
    signal.signal(signal.SIGINT, stop_all)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"Frozen's agent listening on 127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
