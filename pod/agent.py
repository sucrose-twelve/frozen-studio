"""Frozen's agent on a GPU pod.

When the engines run on a rented GPU machine (a Runpod pod) instead of the owner's PC, the worker can't start
programs or read files there itself. This small HTTP service does it for the worker, through the same SSH
tunnel that carries the engines' own ports:

    GET  /health                   {status, roots, memory}: the media folders here, RAM and VRAM
    GET  /models                   what the voice, caption and chat engines can load here
    PUT  /files/<root>/<path>      writes a media file the engines will read (a reference image, a sample)
    GET  /files/<root>/<path>      reads one they wrote (an image, a voice clip)
    POST /services/<name>/start    starts voice, caption or chat, or restarts it with other options
    POST /services/<name>/stop     stops it, which frees its VRAM
    GET  /services/<name>          {running, options, log}: the last lines it printed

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
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOTS = ("input", "output")

# A service that ignores SIGTERM this long is killed outright
STOP_GRACE_SECONDS = 10

# How many lines of a service's output are kept, to explain a start that failed
LOG_LINES = 40


class Service:
    """One engine process the agent owns: started on request, restarted when the options change."""

    def __init__(self, name, build_command, log_dir):
        self.name = name
        self.build_command = build_command
        self.log_path = log_dir / f"{name}.log"
        self.process = None
        self.options = None
        self.log = deque(maxlen=LOG_LINES)
        self.lock = threading.Lock()

    def is_running(self):
        return self.process is not None and self.process.poll() is None

    def start(self, options):
        """Starts the service with `options`, unless it already runs with exactly those.

        Raises ValueError when the options are refused (an unknown model, say).
        """
        with self.lock:
            if self.is_running() and self.options == options:
                return "running"

            command = self.build_command(options)
            self._stop_locked()
            self.log.clear()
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
            self.options = options
            threading.Thread(target=self._read_output, args=(self.process, log_file), daemon=True).start()
            return "started"

    def stop(self):
        with self.lock:
            self._stop_locked()

    def _stop_locked(self):
        process = self.process
        self.process = None
        self.options = None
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
        return {"running": self.is_running(), "options": self.options, "log": list(self.log)}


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
        "--cache", type=Path, required=True, help="Copies of the voice and caption models on the pod's disk"
    )
    parser.add_argument("--media", type=Path, required=True, help="Holds input/ and output/, as ComfyUI sees them")
    parser.add_argument("--logs", type=Path, required=True)
    args = parser.parse_args()

    roots = {root: (args.media / root).resolve() for root in ROOTS}
    for folder in [*roots.values(), args.logs]:
        folder.mkdir(parents=True, exist_ok=True)

    tts_python = args.runtime / "venv-tts/bin/python"
    caption_python = args.runtime / "venv-caption/bin/python"
    llama_server = args.runtime / "llama.cpp/bin/llama-server"
    tts_script = args.app / "tts/server.py"
    caption_script = args.app / "caption/server.py"
    chat_models = args.models / "chat"

    def models_roots(kind):
        """The --models-root arguments of a Python service: the copy on the pod's disk first (stage.sh puts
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
        # The copy on the pod's disk when stage.sh has made it (it renames each file into place when whole)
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

    services = {
        "voice": Service("voice", voice_command, args.logs),
        "caption": Service("caption", caption_command, args.logs),
        "chat": Service("chat", chat_command, args.logs),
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
                    },
                )
            if path == "/models":
                return self.answer(200, installed_models())

            match = re.fullmatch(r"/services/(\w+)", path)
            if match and match[1] in services:
                return self.answer(200, services[match[1]].describe())

            match = re.fullmatch(r"/files/(\w+)/(.+)", path)
            if match:
                file = media_file(match[1], unquote(match[2]))
                if file is None:
                    return self.answer(400, {"message": "That path leaves the media folders"})
                if not file.is_file():
                    return self.answer(404, {"message": f"Not on the pod: {match[2]}"})
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(file.stat().st_size))
                self.end_headers()
                with open(file, "rb") as source:
                    shutil.copyfileobj(source, self.wfile)
                return

            self.answer(404, {"message": "Not found"})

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
            match = re.fullmatch(r"/services/(\w+)/(start|stop)", self.path.split("?")[0])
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
