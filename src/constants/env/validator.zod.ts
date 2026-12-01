import { z } from "zod"

export const envSchema = z.object({
  APP_MODE: z
    .union([z.literal("production"), z.literal("development")])
    .default("development"),
  APP_NAME: z.string().default("project_frozen"),
  APP_URL: z.string().default("http://localhost:8448"),
  TZ: z.string().default("Asia/Bangkok")
})

export const dbSchema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z.string().default("5432"),
  name: z.string().default("postgres"),
  user: z.string().default("postgres"),
  password: z.string().default("password")
})

export const redisSchema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z.string().transform(Number).default(6379),
  username: z.string().default("default"),
  password: z.string().default("password")
})

/**
 * The text-to-speech service the worker starts for voice jobs. Paths are relative to the project root; the
 * defaults are where the README installs things.
 *
 * `modelDir` is the model the Voice form starts on. The other model folders beside it can be picked in the
 * form.
 *
 * `python` is the environment both models (VoxCPM2, Qwen3-TTS) run from.
 *
 * `device` is where they run: `cuda` puts them on the GPU when there is one, `cpu` keeps them in RAM. On
 * the CPU a line takes far longer, but the voice never asks the chat or image models to give their VRAM
 * back.
 */
export const ttsSchema = z.object({
  port: z.string().transform(Number).default(8191),
  python: z.string().default("tts/.venv-design/Scripts/python.exe"),
  modelDir: z.string().default("tts/models/VoxCPM2"),
  device: z.enum(["cuda", "cpu"]).default("cuda")
})

/**
 * The captioning service the worker starts for caption jobs, set up like the text-to-speech one. Any
 * vision-language model transformers can load works: put its folder beside `modelDir`, the model the
 * Caption form starts on, and pick it in the form.
 */
export const captionSchema = z.object({
  port: z.string().transform(Number).default(8192),
  python: z.string().default("caption/.venv/Scripts/python.exe"),
  modelDir: z.string().default("caption/models/Ministral-3-8B-Uncensored-FP8")
})

/**
 * llama.cpp's `llama-server`, which the worker runs for chat replies: one process holds one model, and a job
 * that names another restarts it.
 *
 * - `server` is the executable, relative to the project root.
 * - `modelDir` holds the models as GGUF files; each one is a choice on the Chat page.
 * - `context` is the context length in tokens. 16k took 13–14 GB of VRAM with a 12B model at Q6_K and a
 *   14B at Q5_K_M, on a 16 GB card.
 */
export const chatSchema = z.object({
  port: z.string().transform(Number).default(8194),
  server: z.string().default("chat/bin/llama/llama-server.exe"),
  modelDir: z.string().default("chat/models"),
  context: z.string().transform(Number).default(16_384)
})

/**
 * stable-diffusion.cpp, the second image engine: a program the worker runs once per job, for the model
 * files ComfyUI can't read (text encoders as GGUF).
 *
 * - `cli` is its `sd-cli` executable, relative to the project root.
 * - `modelDirs` are the folders it may take model files from, separated by `;`, searched with their
 *   subfolders. Adding ComfyUI's own models folder lets both engines share one copy of a file.
 */
export const sdCppSchema = z.object({
  cli: z.string().default("sdcpp/bin/sd-cli.exe"),
  modelDirs: z
    .string()
    .default("sdcpp/models")
    .transform((value) =>
      value
        .split(";")
        .map((folder) => folder.trim())
        .filter(Boolean)
    )
})

/**
 * A GPU machine somewhere else (a Runpod pod) that runs the engines instead of this one: ComfyUI, the voice
 * and caption services and llama-server, reached through an SSH tunnel on the same ports as when they run
 * here. `url` is its agent (`pod/agent.py`), which starts and stops the services there, lists their models
 * and moves media files both ways. Left empty, everything runs on this machine.
 */
export const podSchema = z.object({
  url: z.url().optional(),
  /**
   * With a Runpod API key the worker rents the pod itself: the header's switch starts and stops it, a job
   * queued while it is off starts it, and it is let go after `idleMinutes` with nothing to do. Without one
   * the pod and its tunnel are the owner's to run.
   */
  apiKey: z.string().optional(),
  /**
   * The global volume with the models and the packed runtime (`pod/setup.sh`), mounted at `volumePath`.
   */
  volumeId: z.string().optional(),
  volumePath: z.string().default("/workspace_global"),
  /**
   * The cards to try, in order, until one is free: 48 GB ones, Ada (FP8) first.
   */
  gpuTypes: z
    .string()
    .default(
      "NVIDIA L40S;NVIDIA RTX 6000 Ada Generation;NVIDIA L40;NVIDIA A40;NVIDIA RTX A6000"
    )
    .transform((value) =>
      value
        .split(";")
        .map((name) => name.trim())
        .filter(Boolean)
    ),
  image: z.string().default("runpod/pytorch:2.2.0-cu1320-torch280-ubuntu2404"),
  /**
   * The image is built on CUDA 13.2 and won't start on a host whose driver is older.
   */
  minCudaVersion: z.string().default("13.2"),
  /**
   * The pod's own disk: the unpacked runtime (21 GB), the copies of the models (stage.sh: about 120 GB,
   * since loading from the volume crawls) and the media of the session. It costs only while the pod runs.
   */
  diskGb: z.string().transform(Number).default(200),
  idleMinutes: z.string().transform(Number).default(15),
  /**
   * Rent the pod as soon as the worker starts, rather than with the first job or the header's switch. The
   * launcher sets it (`POD_START_NOW=1`) for the worker it starts; `bun run dev` leaves it off.
   */
  startNow: z.boolean().default(false),
  /**
   * The private key whose public half (`<key>.pub`) the pod is created with, for the tunnel.
   */
  sshKey: z.string().optional()
})

/**
 * Where the ComfyUI engine listens and where it keeps its files. The directories must be the ones ComfyUI
 * was started with (`--input-directory` / `--output-directory`): the worker hands it paths relative to them,
 * and the app reads the same files from disk.
 */
export const comfySchema = z.object({
  url: z.url().default("http://127.0.0.1:8188"),
  inputDir: z.string().min(1),
  outputDir: z.string().min(1)
})
