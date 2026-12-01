"""
Frozen's text-to-speech service: the voice models behind a small local HTTP API.

The queue worker starts this process when a voice job arrives and is its only client. It listens on
127.0.0.1 and writes files only under --output-root.

    GET  /health    {"status": "ok", "loaded": false, "model": null, "device": null}
    POST /generate  {"model": "<folder name>", "engine": "voxcpm", "lines": [{"text": "...", "file": "<path>.wav"}],
                     "description": "...", "seed": 1, "reference": "<path>.wav", "reference_text": "...",
                     "joined": "<path>.wav"}
                    answers with one JSON object per line, as things happen:
                        {"event": "loading"}
                        {"event": "line", "index": 0}
                        {"event": "saved", "index": 0, "file": "...", "seconds": 3.2, "sampleRate": 44100}
                        {"event": "done"}  or  {"event": "error", "message": "..."}
    POST /unload    frees the model, and with it the VRAM, until the next /generate

`reference` (optional) is a clip of the voice to keep, and `reference_text` (optional) what is said in it:
VoxCPM2 and Qwen3-TTS Base clone it for every line instead of making a voice up from the description, so a
character sounds the same from one request to the next, or a recording's voice says new lines. With the
text both clone closer. Qwen3-TTS VoiceDesign can't clone and ignores it; Base can only clone. A reference
must lie under --output-root (an earlier clip) or --input-root (an upload). `joined` (optional) writes all the lines into that one file, a short
pause apart, instead of a file per line; its `saved` event has index 0.

A model is a folder under a --models-root (the first that has it), named in each request together with its engine: the family of
model it is, which decides how it is loaded and spoken with (see ENGINES).

A model loads, with everything heavy (torch, transformers), on the first /generate that asks for it, so
the process starts at once and holds no VRAM while nobody is using it. One model is held at a time: asking
for another drops the one in memory first.

--device picks where models run: "cuda" puts them on the GPU when there is one, "cpu" keeps them in RAM
(far slower, but it needs no VRAM).

The worker passes its own process id (--parent-pid). When that process is gone, the service exits rather
than linger with the model in VRAM.
"""

import argparse
import gc
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


# About -1 dBFS: as loud as a clip can go while leaving a little headroom for later processing
TARGET_PEAK = 0.89


def log(message):
    print(f"[tts] {message}", file=sys.stderr, flush=True)


def seed_everything(seed):
    """Makes a generation repeatable: the same seed, text and description give the same clip."""
    import torch

    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def resolve_device(requested):
    """The torch device to load on: the CPU when asked for, or when there is no CUDA GPU."""
    import torch

    if requested == "cuda" and torch.cuda.is_available():
        return "cuda:0"
    return "cpu"


class Engine:
    """
    One family of voice model: how it loads from a folder onto a device and speaks a line. `begin` is
    called once per job, before its first line, with the clip to clone if the request gave one, and
    `release` when the model is dropped.
    """

    def __init__(self):
        self.model = None
        self.device = None

    def begin(self, reference=None, reference_text=None):
        pass

    def release(self):
        pass


class QwenDesignEngine(Engine):
    """
    Qwen3-TTS VoiceDesign: the voice is made up from a description in plain language (age, gender, pitch,
    mood, pace), which the model reads as an instruction. It speaks ten languages; the script here is
    Japanese, and saying so keeps a line written only in kanji from being read as Chinese.

    Every line is made up afresh from the description. The shared seed keeps the lines of a job close, but
    not identical: holding one voice takes the family's cloning model (QwenCloneEngine).
    """

    def load(self, model_dir, device):
        import torch
        from qwen_tts import Qwen3TTSModel

        self.device = device
        self.model = Qwen3TTSModel.from_pretrained(
            model_dir,
            device_map=self.device,
            dtype=torch.bfloat16 if self.device != "cpu" else torch.float32,
        )

    def speak(self, text, description):
        waves, sample_rate = self.model.generate_voice_design(
            text=text, language="Japanese", instruct=description
        )
        return waves[0], sample_rate


class QwenCloneEngine(QwenDesignEngine):
    """
    Qwen3-TTS Base: speaks in the voice of a recording, and can't make one up. Given what the recording
    says, it continues from the recording's own speech (its "ICL" mode), which clones closest; without
    it, only the speaker's voice print is taken. The prompt is built once per job, from the job's clip.
    """

    def __init__(self):
        super().__init__()
        self.prompt = None

    def begin(self, reference=None, reference_text=None):
        if not reference:
            raise ValueError("Qwen3-TTS Base speaks in the voice of a recording: give it one")
        self.prompt = self.model.create_voice_clone_prompt(
            ref_audio=reference,
            ref_text=reference_text or None,
            x_vector_only_mode=not reference_text,
        )

    def release(self):
        self.prompt = None

    def speak(self, text, description):
        waves, sample_rate = self.model.generate_voice_clone(
            text=text, language="Japanese", voice_clone_prompt=self.prompt
        )
        return waves[0], sample_rate


# VoxCPM speaks a line again when its audio runs this many times longer than the text (`retry_badcase`). The
# library's 6.0 let a short Japanese line cloned without its transcript run on for 22 s instead of 4; at 3.0
# that one was retried, and the lines that came out right were left alone.
VOXCPM_RETRY_RATIO = 3.0


class VoxCpmEngine(Engine):
    """
    VoxCPM2: the description goes in parentheses in front of the text, and the model makes up a voice to
    match. It works out the language from the text itself (thirty of them, Thai included) and speaks at
    48 kHz.

    A voice made up twice from one description is two different voices, even with the same seed. So only
    the first line of a job is designed; the others clone that line's clip, which the same model can do,
    and the job stays one speaker. A request that brings its own clip (a chat character's voice sample, a
    recording) clones that one from the first line on, and with what the clip says, also continues from
    its speech (`prompt_wav_path` with `prompt_text`), which clones closer.
    """

    def __init__(self):
        super().__init__()
        # The clip the lines clone: the first line's, on disk, or the request's own
        self.reference = None
        # What the request's own clip says, when it was given
        self.reference_text = None
        # Whether `reference` is a temporary file of this engine's, to delete when done
        self.owns_reference = False

    def begin(self, reference=None, reference_text=None):
        self.release()
        if reference:
            self.reference = reference
            self.reference_text = reference_text or None

    def release(self):
        if self.owns_reference and self.reference and os.path.exists(self.reference):
            os.remove(self.reference)
        self.reference = None
        self.reference_text = None
        self.owns_reference = False

    def load(self, model_dir, device):
        from voxcpm import VoxCPM
        from voxcpm.model import voxcpm2

        self.device = device
        # The checkpoint is bfloat16, which VoxCPM keeps on the CPU. A CPU without bfloat16 units runs it
        # several times slower than float32, and drifts into retried lines as it does on MPS, where the
        # library itself switches to float32. Wrapped once per process
        library_pick = voxcpm2.pick_runtime_dtype
        if not getattr(library_pick, "float32_on_cpu", False):

            def pick(on, configured):
                return "float32" if on == "cpu" else library_pick(on, configured)

            pick.float32_on_cpu = True
            voxcpm2.pick_runtime_dtype = pick
        # The denoiser only cleans up reference recordings for voice cloning, and is fetched from the
        # network when asked for: neither is wanted here
        self.model = VoxCPM.from_pretrained(model_dir, load_denoiser=False, device=device)

    def speak(self, text, description):
        import tempfile

        import soundfile

        sample_rate = self.model.tts_model.sample_rate
        if self.reference:
            continuation = (
                {"prompt_wav_path": self.reference, "prompt_text": self.reference_text}
                if self.reference_text
                else {}
            )
            wave = self.model.generate(
                text=text,
                reference_wav_path=self.reference,
                cfg_value=2.0,
                inference_timesteps=10,
                retry_badcase_ratio_threshold=VOXCPM_RETRY_RATIO,
                **continuation,
            )
            return wave, sample_rate

        # A closing parenthesis inside the description would end it early
        described = description.replace("(", " ").replace(")", " ").strip()
        wave = self.model.generate(
            text=f"({described}){text}",
            cfg_value=2.0,
            inference_timesteps=10,
            retry_badcase_ratio_threshold=VOXCPM_RETRY_RATIO,
        )
        handle, self.reference = tempfile.mkstemp(prefix="frozen-voice-", suffix=".wav")
        self.owns_reference = True
        os.close(handle)
        soundfile.write(self.reference, wave, sample_rate)
        return wave, sample_rate


# The families of model this service can run, by the name the worker asks for them with. A family whose
# package isn't installed fails at its import, with a plain message.
ENGINES = {"qwen": QwenDesignEngine, "qwen-base": QwenCloneEngine, "voxcpm": VoxCpmEngine}


class Voice:
    """The model in use: loaded on first use, and swapped when another is asked for."""

    def __init__(self, models_roots, device):
        # Where model folders are looked for, in order: the first that has the folder is used
        self.models_roots = models_roots
        # Where models load: "cuda" (the GPU when there is one) or "cpu"
        self.requested_device = device
        # The folder name of the model in memory
        self.name = None
        self.engine = None
        # One generation at a time: one GPU, and the worker sends one job at a time anyway
        self.lock = threading.Lock()

    @property
    def is_loaded(self):
        return self.engine is not None

    @property
    def device(self):
        return self.engine.device if self.engine else None

    def folder(self, name):
        """
        The folder of a model, by name, from the first models root that has it. Models are the folders
        directly under a models root, so a name that is a path, or that names nothing there, is refused.

        On a pod the first root is the copy on its own disk and the second the volume: a model folder only
        appears in the copy once it is whole, and loads far faster from there.
        """
        if name in ("", ".", "..") or os.path.basename(name) != name:
            raise ValueError(f"no model named {name!r}")
        for root in self.models_roots:
            path = os.path.join(root, name)
            if os.path.isdir(path):
                return path
        raise ValueError(f"no model named {name!r}")

    def load(self, name, kind):
        if self.is_loaded and self.name == name:
            return

        # One model at a time
        self.unload()
        model_dir = self.folder(name)
        started = time.monotonic()
        engine = ENGINES[kind]()
        try:
            engine.load(model_dir, resolve_device(self.requested_device))
        except ImportError as error:
            raise RuntimeError(
                f"this Python environment can't run {kind} models ({error.name} is not installed)"
            ) from error

        self.engine = engine
        self.name = name
        log(f"{name} loaded on {engine.device} in {time.monotonic() - started:.1f}s")

    def unload(self):
        if not self.is_loaded:
            return

        import torch

        log(f"{self.name} unloaded")
        self.engine.release()
        self.engine = None
        self.name = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()

    def speak(self, text, description, seed):
        """
        Generates one line of speech.

        The same seed is set before every line, so the lines of a job share as much of the voice as the
        description leaves open.

        Returns the samples (mono float32) and the sample rate.
        """
        import numpy

        seed_everything(seed)
        samples, sample_rate = self.engine.speak(text, description)
        samples = numpy.asarray(samples, dtype="float32").reshape(-1)
        # The models don't speak at one level, from each other or from line to line. Every clip is brought
        # up to the same peak so a set of lines sits together.
        peak = float(abs(samples).max()) if samples.size else 0.0
        if peak > 0:
            samples = samples * (TARGET_PEAK / peak)

        return samples, int(sample_rate)


# The silence between two lines written into one file: about a breath
JOIN_PAUSE_SECONDS = 0.3


# While a model loads nothing else is sent, and a client may end a response that stays quiet too long (the
# worker's fetch, in Bun, after 5 minutes): loading from a busy pod volume took longer. So the event that
# started the load is sent again this often until it is done.
HEARTBEAT_SECONDS = 30


def emit_while(emit, event, work):
    """Runs work(), sending `event` every HEARTBEAT_SECONDS meanwhile, and returns what work returned.

    Only this thread writes while work() runs, so the two never write at once.
    """
    done = threading.Event()

    def beat():
        while not done.wait(HEARTBEAT_SECONDS):
            try:
                emit(event)
            except OSError:
                return

    beater = threading.Thread(target=beat, daemon=True)
    beater.start()
    try:
        return work()
    finally:
        done.set()
        beater.join()


def inside(root, file_path):
    """Whether file_path lies under root, after resolving symlinks and `..`."""
    root = os.path.normcase(os.path.realpath(root))
    target = os.path.normcase(os.path.realpath(file_path))
    return target.startswith(root + os.sep)


def make_handler(voice, output_root, input_root):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            # Requests are the worker's; its own log already says what it asked for
            pass

        def send_json(self, status, body):
            data = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def read_json(self):
            length = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(length) or b"{}")

        def do_GET(self):
            if self.path != "/health":
                return self.send_json(404, {"message": "Not found"})

            self.send_json(
                200,
                {
                    "status": "ok",
                    "loaded": voice.is_loaded,
                    "model": voice.name,
                    "device": voice.device,
                },
            )

        def do_POST(self):
            if self.path == "/unload":
                with voice.lock:
                    voice.unload()
                return self.send_json(200, {"status": "ok"})
            if self.path == "/generate":
                return self.generate()

            self.send_json(404, {"message": "Not found"})

        def generate(self):
            try:
                body = self.read_json()
                model = str(body["model"])
                voice.folder(model)
                kind = str(body["engine"])
                if kind not in ENGINES:
                    raise ValueError(f"no engine named {kind!r}")
                lines = body["lines"]
                description = str(body["description"])
                seed = int(body["seed"])
                reference = body.get("reference")
                reference_text = str(body.get("reference_text") or "").strip()
                joined = body.get("joined")
                roots = [root for root in (output_root, input_root) if root]
                if reference and not (
                    any(inside(root, reference) for root in roots) and os.path.isfile(reference)
                ):
                    raise ValueError(f"{reference} is not a clip in the output or input folder")
                if joined and not inside(output_root, joined):
                    raise ValueError(f"{joined} is outside the output folder")
                for line in [] if joined else lines:
                    if not inside(output_root, line["file"]):
                        raise ValueError(f"{line['file']} is outside the output folder")
            except (KeyError, TypeError, ValueError) as error:
                return self.send_json(400, {"message": f"Bad request: {error}"})

            # No Content-Length: the body ends when the connection closes, and each event is flushed as it
            # is written so the worker can follow along
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()

            def emit(event):
                self.wfile.write((json.dumps(event, ensure_ascii=False) + "\n").encode("utf-8"))
                self.wfile.flush()

            try:
                with voice.lock:
                    if voice.name != model:
                        emit({"event": "loading"})
                        emit_while(emit, {"event": "loading"}, lambda: voice.load(model, kind))

                    import numpy
                    import soundfile

                    voice.engine.begin(reference, reference_text)
                    pieces = []
                    for index, line in enumerate(lines):
                        emit({"event": "line", "index": index})
                        started = time.monotonic()
                        samples, sample_rate = voice.speak(str(line["text"]), description, seed)
                        if joined:
                            if pieces:
                                pause = int(sample_rate * JOIN_PAUSE_SECONDS)
                                pieces.append(numpy.zeros(pause, dtype="float32"))
                            pieces.append(samples)
                            log(f"line {index + 1}/{len(lines)} in {time.monotonic() - started:.1f}s")
                            continue

                        os.makedirs(os.path.dirname(line["file"]), exist_ok=True)
                        soundfile.write(line["file"], samples, sample_rate, subtype="PCM_16")
                        seconds = len(samples) / sample_rate
                        log(f"line {index + 1}/{len(lines)}: {seconds:.1f}s of audio in {time.monotonic() - started:.1f}s")
                        emit(
                            {
                                "event": "saved",
                                "index": index,
                                "file": line["file"],
                                "seconds": round(seconds, 3),
                                "sampleRate": sample_rate,
                            }
                        )

                    if joined and pieces:
                        samples = numpy.concatenate(pieces)
                        os.makedirs(os.path.dirname(joined), exist_ok=True)
                        soundfile.write(joined, samples, sample_rate, subtype="PCM_16")
                        emit(
                            {
                                "event": "saved",
                                "index": 0,
                                "file": joined,
                                "seconds": round(len(samples) / sample_rate, 3),
                                "sampleRate": sample_rate,
                            }
                        )

                    emit({"event": "done"})
            except (BrokenPipeError, ConnectionError):
                # The worker hung up (a canceled job): nobody is left to tell
                log("client disconnected, generation stopped")
            except Exception as error:  # noqa: BLE001 - whatever went wrong, the worker has to hear it
                log(f"generation failed: {error!r}")
                try:
                    emit({"event": "error", "message": str(error) or error.__class__.__name__})
                except OSError:
                    pass

    return Handler


def exit_with_parent(parent_pid):
    """
    Blocks until the process that started this one is gone, then exits.

    Watching stdin for end-of-file would be simpler, and on Windows it deadlocks: while a thread sits in a
    read on a stdin pipe, the child processes the model's libraries start during loading never come up, and
    the whole service hangs. So the parent is watched by its process id instead.
    """
    if os.name == "nt":
        import ctypes

        SYNCHRONIZE = 0x00100000
        INFINITE = 0xFFFFFFFF
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]

        handle = kernel32.OpenProcess(SYNCHRONIZE, False, parent_pid)
        if handle:
            # Returns when the process ends, however it ends
            kernel32.WaitForSingleObject(handle, INFINITE)
    else:
        while True:
            try:
                os.kill(parent_pid, 0)
            except OSError:
                break
            time.sleep(2)

    log("the worker is gone, exiting")
    os._exit(0)


def main():
    parser = argparse.ArgumentParser(description="Frozen's text-to-speech service")
    parser.add_argument("--port", type=int, default=8191)
    parser.add_argument(
        "--models-root",
        required=True,
        action="append",
        help="Folder with one folder per model inside; given more than once, the first that has a model is used",
    )
    parser.add_argument("--output-root", required=True, help="Files may only be written under here")
    parser.add_argument(
        "--input-root", default=None, help="Uploaded recordings to clone may also be read from here"
    )
    parser.add_argument(
        "--device",
        choices=["cuda", "cpu"],
        default="cuda",
        help="Where models run: the GPU when there is one, or the CPU",
    )
    parser.add_argument(
        "--parent-pid",
        type=int,
        help="Exit when this process is gone. Without it the service runs until it is stopped",
    )
    args = parser.parse_args()

    voice = Voice([os.path.abspath(root) for root in args.models_root], args.device)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(voice, args.output_root, args.input_root))
    if args.parent_pid:
        threading.Thread(target=exit_with_parent, args=(args.parent_pid,), daemon=True).start()

    log(f"listening on http://127.0.0.1:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
