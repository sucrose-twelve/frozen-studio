# The engine — jobs, queue, worker, ComfyUI, voice, caption, chat

```
Browser ──► Next.js app ──► Postgres   jobs, assets, job_inputs
   ▲            │  ▲
   │ SSE        │  └────── Redis       frozen:queue · frozen:engine · frozen:events · frozen:control
   └────────────┘             ▲
                              │            ┌──► ComfyUI ──────────► images, cutouts
                           Worker ─────────┼──► tts/server.py ────► voice clips
                                           ├──► caption/server.py ► descriptions and prompts
                                           └──► chat/ llama-server ► chat replies
```

Two processes share this repo:

- The **app** (Next.js) validates input, writes rows, pushes job ids to Redis and reads
  results. It never calls an engine.
- The **worker** (`bun run worker` → `tests/worker.spec.ts` → `src/worker/`) is the only
  client of the engines. It runs one job at a time per GPU, since the models don't fit
  side by side: one lane for this PC and, with a pod, one for the pod, side by side (see
  "Engines on a pod").

And five engines do the generating:

- **ComfyUI**, for image, cutout and upscale jobs. It is a separate program, started by
  hand or by `launcher/Frozen.ps1`; the worker waits for it and never starts or stops it.
- The **voice service** (`tts/server.py`), for voice jobs. It belongs to this project: the
  worker starts it when the first voice job arrives and stops it when it exits. See
  [the voice engine](#the-voice-engine).
- The **captioning service** (`caption/server.py`), for caption jobs, owned by the worker
  in the same way. See [the caption engine](#the-caption-engine).
- **llama.cpp's server** (`chat/bin/llama/llama-server.exe`), for chat replies, also owned
  by the worker. See [the chat engine](#the-chat-engine).

There is exactly one worker. A second one refuses to start while the first is alive (it
watches whether the status in Redis keeps getting newer), since it would run a second job
on the same GPU and fail the first worker's job as interrupted.

Postgres is the record; Redis is the transport. If they disagree, Postgres wins (see
[recovery](#recovery)).

## Redis

All names are in `REDIS_KEYS` (`@/constants`) and prefixed `frozen:`.

| Name             | Type    | Written by | Read by  | Holds                                                                                             |
| ---------------- | ------- | ---------- | -------- | ------------------------------------------------------------------------------------------------- |
| `frozen:queue`   | list    | app        | worker   | Job ids. `LPUSH` to add, `BRPOP` to take, `LREM` to drop. A chat reply is `RPUSH`ed, to the front |
| `frozen:engine`  | string  | worker     | app      | JSON `Engine.Status`, rewritten every 4 s with a 15 s TTL                                         |
| `frozen:events`  | pub/sub | worker/app | browsers | JSON `Engine.Event`, relayed by `/api/events`                                                     |
| `frozen:control` | pub/sub | app        | worker   | JSON `Engine.Control` (`{ type: "cancel", id }`)                                                  |

A missing `frozen:engine` key means the worker isn't running: the header says "Worker
offline" and the forms can't know what is installed.

App code uses `@/libs/queue` (`enqueueJobs`, `dequeueJobs`, `requestCancel`,
`publishEvent`, `readEngineStatus`), never raw commands.

## A job's life

| Status      | Set by | When                                                                              |
| ----------- | ------ | --------------------------------------------------------------------------------- |
| `queued`    | app    | `createJob` / `rerollJob` wrote the row                                           |
| `running`   | worker | It took the id off the queue and the job's engine is up                           |
| `succeeded` | worker | The engine finished and the files became `assets` rows (a caption: `jobs.result`) |
| `failed`    | worker | Anything threw; the message is in `jobs.error`                                    |
| `canceled`  | either | The app (still queued) or the worker (running, after interrupt)                   |

Every change is published as `{ type: "job", id, status, error? }`. A chat reply also
publishes its text so far as `{ type: "chat", id, messageId, text }`.

### Queueing a job

`createJob` (`actions/jobs/create.ts`):

1. Parses the form with `jobValidator` (a union on `kind`).
2. Turns the form into stored **params** (`toImageParams` / `toVoiceParams` /
   `toCaptionParams` in `@/libs/job`): resolves the pixel size, picks a random seed when
   none was given.
3. Inserts the `jobs` row and its `job_inputs` (the reference images, in order).
4. Pushes the id onto its lane's queue (`laneOf` in `@/libs/lane`) and returns it, so the
   client can put the job on the canvas.

`params` (`Media.JobParams`) is what actually ran, complete enough to run it again:
"Reroll" copies it with a new seed, "Reuse settings" loads it back into the form. A
cutout, upscale or caption job takes one image; the form queues one job per image (the
Tools form for cutout and upscale, one tool at a time). A voice job keeps its whole script
in `jobs.prompt` and makes one clip per line (`scriptLines` in `@/libs/job` is the one
place that splits it).

### Running it

`worker/index.ts` pops an id and calls `runJob`, which re-reads the row (a job no longer
`queued` was canceled or deleted while waiting, and is skipped), waits for ComfyUI when
the job runs on it (`runsOnComfy`), marks it `running`, and hands it to `processJob`
(`worker/process.ts`). A voice job goes straight to `runVoiceJob` and a caption job to
`runCaptionJob` (both below). The others run on ComfyUI:

1. Load the job's inputs and turn each into the name ComfyUI's `LoadImage` takes
   (`comfyImageName`).
2. Build the workflow for the job's kind (below).
3. `POST /prompt`, and set `control.cancel` to interrupt that prompt.
4. `watchPrompt` follows the run on ComfyUI's websocket (`worker/comfy-socket.ts`): which
   node is executing, sampler progress, the end or the error. If the socket drops, it
   falls back to polling `/history`.
5. Each node start looks up its **label** and publishes
   `{ type: "progress", id, label, value, max }`; `max` is 0 while there is nothing to
   count, which the canvas shows as an indeterminate bar.
6. Read which files the save nodes wrote from the history, and insert them as `assets`.

### Canceling

- Still `queued`: the app flips the row to `canceled` itself (a conditional update, so it
  can't race the worker), removes the id from the list, and publishes the event.
- `running`: the app publishes a cancel on `frozen:control`. The worker sets
  `control.isCanceled` and calls `control.cancel`, which whatever runs the job has set:
  interrupt the prompt on ComfyUI, or stop the job's Python service. The run ends as
  `canceled`.
- The worker marks a job `running` only from `queued` (a conditional update too), so
  whichever of the two comes first wins, and a cancel that lands after it finds the run.
- **ComfyUI loses an interrupt** that lands after it takes the prompt off its queue but
  before the run starts: it logs "Interrupting prompt", then clears the flag and runs to
  the end (found 2026-12-18, ComfyUI 0.46.1). An early cancel hits exactly that gap, so
  `runComfyGraph` doesn't queue a prompt for a job already canceled, sends the interrupt
  again every second until the run ends, and still ends the job `canceled` (its files not
  made assets) if the run finished anyway.
- **A prompt taken off ComfyUI's queue never gets a history record.** When ComfyUI is busy
  with someone else's run, Frozen's prompt waits, and a cancel deletes it from the queue.
  So `watchPrompt`, once the job is canceled, also asks ComfyUI's `/queue`
  (`isPromptQueued`) and ends the watch as canceled when the prompt is in neither list;
  before this, the lane waited on it forever.

### Recovery

When the worker starts, it puts Redis back in step with Postgres: a job still `running`
belonged to a worker that is gone and becomes `failed`; a `queued` job missing from the
list is pushed again, oldest first. On `SIGINT` it interrupts the running job, marks it
failed, stops the Python services and deletes its status key.

## Building workflows

A workflow is ComfyUI's API-format JSON: `{ "<id>": { class_type, inputs } }`. They are
built in code, one file per job kind in `src/libs/comfy/graphs/`, with `GraphBuilder`
(`builder.ts`):

```ts
const builder = new GraphBuilder()
const image = builder.add("LoadImage", { image: name }, "Reading the image")
const mask = output(image, 1)
const saved = builder.add("SaveImage", {
  images: image,
  filename_prefix: outputPrefix(jobId, "image")
})
builder.output(saved, "output", "image")

return builder.build()
```

- `add(classType, inputs, label?)` returns a reference to the node's first output; pass it
  as another node's input to wire them. `output(ref, n)` is its n-th output.
- The optional **label** is what the user reads while that node runs ("Painting", "Part
  2/3: drawing the motion"). Label the nodes that take time; the rest inherit the last
  label. Write labels as plain progress text, capitalised, no trailing period.
- `builder.output(saveNode, role, kind)` marks a save node's files as results. Only marked
  nodes become assets, each with that `role`.
- Shared pieces live in `shared.ts`: `outputPrefix`, `loadReference` (flattens
  transparency onto white, which the models need), `removeBackground`.

| File         | Builds                                                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image.ts`   | `addImage`, on the model's family: Qwen-Image 2.1 (text to image, an edit with references), MOSS-Image (text to image, an edit with its edit LoRA) or Anima (text to image, a redraw of one reference at a denoise). Optional LoRA and cutout copy |
| `video.ts`   | `buildFrameCutoutGraph`: an Animate job's frames (made by sd-cli, not ComfyUI) cut out on the pod's ComfyUI, saved as role `frame`                                                                                                                 |
| `cutout.ts`  | BiRefNet background removal for one image                                                                                                                                                                                                          |
| `upscale.ts` | One image enlarged with the upscale model (4x-AnimeSharp), then Lanczos to `params.width` × `params.height` (`upscaleSize`: 1920 px on the long side, an aspect close to the image's exactly). Keeps transparency                                  |

Rules that keep them honest:

- **The model is the job's choice.** Each form starts with a `ModelSelect` over what
  `Engine.Models` lists for its kind, and the pick is stored in the job's params
  (`params.model`). The Image form has a second one for the text encoder
  (`params.textEncoder`), since more than one build of it can be installed.
- **The Image form runs more than one family** (`Media.ImageFamily`: Qwen-Image 2.1,
  MOSS-Image, Anima). A file's family is read from its name (`imageFamily` in
  `@/libs/image-model`), `Engine.Models.image` lists each family's models, text encoders,
  VAE and LoRAs, and `IMAGE_FAMILY_SAMPLING` holds how each is sampled and whether it can
  edit. Picking a model of another family resets the form's sampling to that family's. The
  order of `IMAGE_FAMILIES` is the order of the Model list, so its first installed family
  is the default: what the form starts on. A new family needs: its patterns in
  `discoverModels`, an entry in those constants, and an `add…Image` builder that
  `addImage` dispatches to.
- **Editing is the family's to describe** (`editing` in `IMAGE_FAMILY_SAMPLING`): built in
  (Qwen-Image) or through an edit LoRA (MOSS-Image, `Engine.ImageModels.editLora`).
  `canEditImages` has the last word: MOSS-Image is kept from editing for now (its edits
  lost the reference's style), so the form and `createJob` both refuse references with it.
  Anima can't edit, but redraws one reference (`editing: "redraw"`, `maxReferences` 1):
  the picture is encoded and sampled over at `params.denoise` (`REDRAW_DENOISE`), so its
  pose and layout stay and the drawing becomes Anima's. The edit LoRA is found by
  `discoverModels` and added by the builder itself; it is not one of the LoRAs the form
  offers. A family whose edits are sampled differently says so too (`edit`), and the form
  swaps those settings in and out with the first and the last reference
  (`imageSamplingDefaults`).
- **Model file names are never hard-coded.** `discoverModels()` (`comfy/discover.ts`) asks
  ComfyUI which files it has and matches them by pattern; the worker adds the voice and
  caption engines (`findVoiceModels`, `findCaptionModels`), and the result
  (`Engine.Models`) travels in the engine status. A builder throws a plain message when
  its models are missing, and the form already blocks submission with a note.
- **What a model needs is written where it is used**, as a comment with the reason: the
  sampler per mode, the negative prompt that must not be empty, the 32px size grid. Those
  were found by testing; don't "simplify" them away.
- **Sizes are computed in one place** (`IMAGE_SIZES` in `@/constants/media.ts`) and used
  by both the form's summary line and the builder, so the UI never promises what the
  workflow doesn't do.
- Check a node's inputs against the running ComfyUI before using it:
  `curl -s http://127.0.0.1:8188/object_info/<NodeClass>`.

## The Python services

The voice and caption engines are each a small HTTP service in Python, with an environment
and a model folder of their own. `worker/service.ts` (`createPythonService`) is what the
worker runs them with, and what a third one would use:

- **The worker owns the process.** It starts the service for the first job that needs it
  (`start`), reuses one that already answers, and stops them all on exit (`stopServices`).
  The service is given the worker's process id and exits when that process is gone, so a
  killed worker doesn't leave a model in VRAM.
- **Don't watch stdin for that.** A thread blocked reading a stdin pipe deadlocks the
  whole service on Windows as soon as the model's libraries start a child process while
  loading. The parent is watched by process id (`exit_with_parent` in the servers), and
  the service is started with stdin closed.
- **Stopping kills the tree.** On Windows the environment's `python.exe` is a launcher
  with the real interpreter as its child; `stop` uses `taskkill /T`. Stopping is also how
  a running job is canceled.
- **A request is answered as a stream** of JSON events, one per line (`stream`), which the
  job's runner turns into progress labels and results.
- **A service can have several models.** They are the folders beside its default one
  (`TTS_MODEL_DIR`, `CAPTION_MODEL_DIR`), found by `findModelFolders` and listed in
  `Engine.Models` with the default first. The service is started with that parent folder
  (`--models-root`) and every request names the folder to use (`model`, from the job's
  params). It holds one model at a time and swaps when a job names another.
- **Every service has `GET /health`** (`{ status, loaded, device }`, answered as soon as
  Python is up, before anything heavy loads) **and `POST /unload`**, which drops the model
  and its VRAM until the next request. `claimGpu` relies on both.

## The voice engine

Voice jobs don't touch ComfyUI. `runVoiceJob` (`worker/voice.ts`) talks to
`tts/server.py`, a small HTTP service around the voice models that listens on
`127.0.0.1:<TTS_PORT>`:

| Request          | Does                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------- |
| `GET /health`    | `{ status, loaded, device }`. Answers as soon as Python is up; nothing heavy is loaded yet           |
| `POST /generate` | Speaks `lines` (`{ text, file }`) with one `description` and `seed`; streams one JSON event per line |
| `POST /unload`   | Drops the model, and its VRAM, until the next `/generate`                                            |

- **Three families of model** (`Media.VoiceFamily`, read from the folder's name by
  `voiceFamily`): VoxCPM2 (the default), Qwen3-TTS VoiceDesign (`qwen`) and Qwen3-TTS Base
  (`qwen-base`, a folder with "Base" in its name). Each is an `Engine` class in
  `server.py` (how it loads, how it speaks a line), and a request names the one its model
  needs (`engine`). All run from one Python environment, `tts/.venv-design`
  (`TTS_PYTHON`).
- **GPU or CPU** (`TTS_DEVICE`, passed as `--device`): `cuda` loads on the GPU when there
  is one, `cpu` keeps the models in RAM. The service on the CPU is created with
  `onGpu: false`, so `claimGpu` leaves it out both ways: it neither unloads the chat or
  ComfyUI models before a voice job nor is unloaded by them. On the CPU, VoxCPM2 runs in
  float32 (`VoxCpmEngine.load` wraps the library's `pick_runtime_dtype`): the checkpoint's
  bfloat16 was 1.8× slower on the owner's i7-14700F and drifted into retried lines. A line
  of about 4 s took VoxCPM2 4–5 s on the GPU and 27–30 s on that CPU; Qwen3-TTS 7–12 s on
  the GPU and 23 s on the CPU.
- **Installed or not** is read from disk, by `findVoiceModels()`: the script, and every
  environment's Python, and every model folder that holds its family's files (`IS_MODEL`).
  That is all `Engine.Models.voice` means; nothing is started to find out.
- **The worker owns the process.** It starts the service for the first voice job (`start`
  of `createPythonService`), reuses one that already answers, and stops it on exit. The
  service is given the worker's process id and exits when that process is gone, so a
  killed worker doesn't leave the model in VRAM.
- **Don't watch stdin for that.** A thread blocked reading a stdin pipe deadlocks the
  whole service on Windows as soon as the model's libraries start a child process while
  loading. The parent is watched by process id (`exit_with_parent` in `server.py`), and
  the service is started with stdin closed.
- **Stopping kills the tree.** On Windows the environment's `python.exe` is a launcher
  with the real interpreter as its child; its `stop` uses `taskkill /T`. Stopping is also
  how a running voice job is canceled.
- **Events** from `/generate` (`loading`, `line`, `saved`, `done`, `error`) become
  progress labels ("Loading the voice model", "Speaking · 2 / 5") and, for `saved`, an
  `assets` row of kind `audio`.
- **The voice** is not a speaker id. The model is told what the speaker sounds like
  (`params.description`), and the presets in `VOICE_PRESETS` are such descriptions, in
  plain words; both families make a voice up from them. The form's advice per family is
  `VOICE_FAMILY_NOTES`.
- **One job, one speaker.** Every line gets the same seed, but a voice made up twice from
  one description is two voices, so VoxCPM2 only designs the first line and clones its
  clip for the rest (`VoxCpmEngine`); VoiceDesign can't clone, and its lines can differ a
  little.
- **Cloning a recording.** A voice job can bring a recording (`reference`, an audio upload
  kept as the job's one input, so Reroll and Reuse settings carry it) and what is said in
  it (`params.referenceText`). What a family does with it is `voiceCloning`: VoxCPM2
  clones it when it is there (the description is then unused), Qwen3-TTS Base needs it
  (`QwenCloneEngine`, which can't make a voice up), VoiceDesign refuses it. The validator
  enforces this, and the form says it (`VOICE_FAMILY_NOTES.reference`). With the text both
  clone closer: VoxCPM2 continues from the clip (`prompt_wav_path` + `prompt_text`), Qwen
  uses its ICL mode; without it, Qwen takes the voice print alone. The browser re-encodes
  a recording to 16-bit mono WAV and cuts it to `VOICE_REFERENCE_MAX_SECONDS`
  (`prepareRecording`); `/api/uploads` takes it beside images (`readWavSeconds`). The
  service reads references from `--output-root` (earlier clips) and `--input-root`
  (uploads) only. Qwen Base is left out of a character's voice models: a character's
  sample is made up from its description.
- **VoxCPM2 retries a line that runs long** (`VOXCPM_RETRY_RATIO`, 3.0 rather than the
  library's 6.0): a short line cloned without its transcript ran on for 22 s instead of 4.
- **A load says it is still loading** every 30 s (`emit_while`, in both Python services):
  the worker's fetch, in Bun, ends a response that stays quiet for 5 minutes, and a model
  read from a busy pod volume took longer.
- **The text** goes in as it is. Qwen3-TTS is told the script is Japanese; VoxCPM2 works
  the language out. Each clip is normalised to one peak level.
- **Python packages** are in `tts/requirements.txt`, with the reason next to each pin that
  isn't obvious. PyTorch must be the CUDA 12.8 build for RTX 50-series cards.

A request can be tried by hand, with the service started in a terminal:

```sh
tts/.venv-design/Scripts/python.exe tts/server.py --models-root tts/models --output-root D:/tmp
curl -s -X POST http://127.0.0.1:8191/generate -H "Content-Type: application/json" \
  -d '{"model":"VoxCPM2","engine":"voxcpm","lines":[{"text":"こんにちは。","file":"D:/tmp/a/hello.wav"}],"description":"A calm woman with a warm voice.","seed":1}'
```

## The caption engine

Caption jobs don't touch ComfyUI either. `runCaptionJob` (`worker/caption.ts`) talks to
`caption/server.py`, which keeps a vision-language model (Huihui's abliterated Qwen3-VL
4B, an uncensored fine-tune made for captioning) and listens on
`127.0.0.1:<CAPTION_PORT>`:

| Request         | Does                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------- |
| `POST /caption` | Reads one `image` (a path) in a `mode` and `style`, with a `prompt`; streams JSON events |
| `GET /health`   | As above                                                                                 |
| `POST /unload`  | As above                                                                                 |

- **The result is text, so it lives on the job**: `jobs.result` (`Media.Caption`:
  `description`, `positive`, `negative`), not an `assets` row. The job's image is its one
  input, which is also its cover in the recent strip. Captions don't appear in the
  gallery, which lists assets; they have the Caption page (`/caption`), whose recent strip
  lists caption jobs only, as the studio's lists everything else.
- **Two modes** (`params.mode`). `prompts` writes a description and a positive and a
  negative prompt, and the job's prompt is optional guidance. `answer` does whatever the
  job's prompt says with the image, in plain text: the reply is stored as `description`,
  with both prompts empty. The user's text is `jobs.prompt`, as for every other kind.
- **One answer, three fields** (in `prompts` mode). The model is asked for a JSON object.
  `parse_answer` reads it, picks the fields out one by one when the JSON is broken or cut
  off, and failing that keeps the whole answer as the description.
- **The negative prompt is advice.** What to keep out can't be seen in an image; the model
  suggests what suits that kind of image. The UI says so next to it.
- **Greedy decoding with a repetition penalty.** No seed: the same image and settings give
  the same text, so there is no "Reroll". Without the penalty the model repeats its own
  sentences until the token limit.
- **FP8 weights stay FP8** (`keep_in_fp8`). PyTorch can't compute in FP8, so loading
  widens the weights to 16 bits, about 18 GB for this model. Each layer whose values
  survive the trip to FP8 and back keeps them in 8 bits and widens them only while it
  computes: about 10 GB, and nothing lost. A model stored in full precision is left as it
  loaded.
- **Any vision-language model works.** The service loads a model through transformers'
  Auto classes, so a folder with a `config.json` and weights under `caption/models` is a
  model the form can pick; its name in the UI is the folder's.
- **It only reads images** from under the folders it was started with (`--image-root`):
  Frozen's subfolders of ComfyUI's input and output directories.
- **Python packages** are in `caption/requirements.txt`. The environment is separate from
  the voice one because the two need different major versions of transformers.

```sh
caption/.venv/Scripts/python.exe caption/server.py --models-root caption/models --image-root D:/tmp
curl -s -X POST http://127.0.0.1:8192/caption -H "Content-Type: application/json" \
  -d '{"model":"Huihui-Qwen3-VL-4B-Instruct-abliterated","image":"D:/tmp/apple.png","mode":"prompts","style":"prose","prompt":""}'
```

## The chat engine

A chat reply is a job of kind `chat`, queued by the Chat page's actions
(`app/(studio)/chat/actions/create.ts`), not by `createJob`. The app saves the user's
message and an **empty assistant message**, then a job whose params name the chat and that
message (`Media.ChatParams`), and `RPUSH`es it so it runs next: someone is waiting for it.
One reply at a time per chat; the actions refuse a second.

`runChatJob` (`worker/chat.ts`) talks to `llama-server`, which `worker/llama.ts` runs:

- **One process, one model.** It is started with
  `--model <file> --ctx-size CHAT_CONTEXT --parallel 1 --flash-attn on`, every layer on
  the GPU. A job that names another model restarts it; `unload` stops it (a 10 GB model
  reads back from disk in a few seconds). It is in the same registry as the Python
  services (`registerService`), so `claimGpu` clears the card for it, other jobs make it
  let go, and the header lists it.
- **It can't watch the worker's process.** Its pid is kept in
  `chat/bin/llama/llama-server.pid`, and the next start (or `stop`) kills a server a
  killed worker left behind. The launcher's Quit stops anything running from `chat/`.
- **The prompt is built in the worker** (`@/libs/chat-prompt`): the card section by
  section (`chatSystemText`), then the conversation path (`messagePath` in `@/libs/chat`)
  up to the reply's parent, with `{{char}}` / `{{user}}` filled in. Its format follows the
  model's name (`chatFormat`): ChatML for Qwen, ending on an empty `<think>` block so
  Qwen3 answers without reasoning first; Mistral's `[INST]` turns for Mistral Nemo builds,
  with the system text inside the first `[INST]` (Rocinante's card says not to use
  `[SYSTEM_PROMPT]`); anything else through the file's own template (`/apply-template`).
  The two hand-written formats were tested with a Thai card; don't fold them into the
  template path.
- **The context is a budget.** Tokens are counted by the server (`/tokenize`). Past
  `CHAT_SUMMARY.triggerShare` of it (the context less `maxTokens`), the reply first has
  the chat model **summarize the older turns** (`summarize` in `worker/chat.ts`,
  `summarySystemText`): the summary so far plus the turns after it become one new summary,
  saved on the last turn it covers (`chat_messages.summary`), and the newest turns stay
  word for word: `keepShare` of the room the card leaves under the trigger. The prompt
  carries the newest summary on the branch as "The story so far" in the system text and
  the turns after its message. The job reports "Summarizing the story so far" while it
  writes (a few seconds). If the prompt still doesn't fit, the oldest turns are dropped,
  never the card or the first turn left. The Chat page shows the summary in its right
  panel, where it can be edited (`updateStory`); editing a message clears the summaries on
  it and under it.
- **Streaming.** `/completion` with `stream: true`. Every `CHAT_STREAM_INTERVAL_MS` the
  text so far goes out as a `chat` event (the whole text, so a page that opens mid-reply
  catches up), and every `CHAT_SAVE_INTERVAL_MS` it is written to the message, so a worker
  that dies loses little.
- **Stopping** aborts the request; the server and its model stay. The reply keeps what was
  written, and the job ends `canceled`.
- **Sampling** is the chat's (`chats.settings`), copied into the job's params:
  temperature, min-p (top-p and top-k off), a light repeat penalty, and DRY.
- **Against replies that copy the last one.** At temperature 0.7 Qwen3 began copying its
  previous reply from about the fifth turn (same opening, the user's words echoed back,
  same closing line). Three things stop it, all tested together: DRY looks back
  `CHAT_DRY.range` tokens (llama-server's default of 64 is less than a paragraph of Thai),
  the default temperature is 0.85, and the system text ends with a "How to reply" rule
  (`chatSystemText`). DRY over the whole context broke Thai spelling and names the
  character had to recall, so the range stays at a few replies and runs under
  `CHAT_DRY.allowedLength` tokens go free. Don't add names to DRY's sequence breakers: a
  paragraph with the name in it then repeats unchecked.

```sh
chat/bin/llama/llama-server.exe --model chat/models/<file>.gguf --n-gpu-layers 99 --ctx-size 16384 --port 8194
curl -s http://127.0.0.1:8194/completion -d '{"prompt":"Hello","n_predict":16}'
```

### Spoken messages

A **speech job** (`kind: "speech"`, `worker/speech.ts`) says a chat message aloud in its
character's voice, or, with `messageId` null, makes the character's **voice sample**. The
voice is set in the character editor (`characters.voice`: model, description, language,
seed, sample). Both kinds are `RPUSH`ed like a reply.

- **What is spoken** is the dialogue only (`dialogueOf` in `@/libs/chat`: the parts in
  quotes, or the text less its `*actions*`). When the character speaks Japanese and the
  dialogue has no kana, the **chat model translates it** (`translationSystemText`, low
  temperature), so the job claims the GPU for llama first and the voice model after. The
  text that was spoken is kept on the message (`speech_text`) and shown under the player.
- **One voice.** The sample is made up once from the description (a new seed each time);
  every message after it is spoken by **cloning the sample** (`reference` in
  `tts/server.py`). Only VoxCPM2 clones; the other families make a voice up per message. A
  new sample replaces the old one and deletes the old clip.
- **One clip per message.** The lines (`speechLines`, at most `SPEECH_MAX_LINE_LENGTH`
  characters, cut at sentence ends) are written into one file (`joined`), a short pause
  apart: `<output>/frozen/<jobId>/speech.wav`. It is an asset of the speech job, kept out
  of the gallery (`readGallery` skips speech jobs).
- **Cleanup.** Editing a message drops its clip (`deleteSpeech`); deleting messages, a
  chat or a character deletes their speech jobs and clips.
- **Timing, measured:** a sample took 53 s the first time (VoxCPM2 loading); a
  300-character Japanese line took about 70 s: a few seconds to translate (Qwen3-14B
  reloading) and about one second of compute per second of audio. The next reply then
  reloads the chat model.

Chat and speech jobs (`CHAT_JOB_KINDS`) stay out of the studio's job UI: no refresh of
other pages when one ends (`job-events.tsx`), no recent strip and no gallery. Jobs have no
toasts: a job that waits or runs shows on the studio's canvas (`JobProgress`: its
settings, progress, prompt, and dots that pulse while it runs). A failed reply or speech
shows its error on its message.

### Adding a kind of job

1. `Media.JobKind` and a `…Params` type in `src/types/schema.d.ts`; add it to `JOB_KINDS`
   and its labels in `constants/media.ts`.
2. A validator in `actions/jobs/validator.zod.ts`, added to `jobValidator`; a `to…Params`
   in `@/libs/job` and a branch in `createJob`.
3. What it needs installed, in `Engine.Models`: from ComfyUI in `discoverModels`, from
   elsewhere in `allModels` (`worker/engine.ts`).
4. How it runs: a builder in `comfy/graphs/` and a `case` in `processJob`, or, off
   ComfyUI, its own runner called from the top of `processJob` as `runVoiceJob` is (and
   the kind added to `runsOnComfy`). Either way it sets `control.cancel` and ends by
   inserting `assets`, or for a result that is text, by writing `jobs.result`.
5. A form in `(studio)/components/`, starting with a `ModelSelect` when the kind has
   models to choose from, mounted in `studio-forms.tsx` with its icon (or, like Caption,
   on a page of its own with a link in the header), and its result: in `job-result.tsx`,
   or a view of its own picked in `job-canvas.tsx` (`voice-result.tsx`,
   `caption-result.tsx`).
6. The gallery and the recent strip, when the result isn't a picture: the gallery shows
   one kind at a time (`GALLERY_KINDS`), pictures as a grid of tiles, voice clips as a
   list of the rows the studio shows them in (`voice-clip.tsx`).

## Media on disk

Frozen keeps no media folder of its own. Files live in the directories ComfyUI was started
with (`COMFY_INPUT_DIR`, `COMFY_OUTPUT_DIR`), inside a `frozen/` subfolder
(`MEDIA_FOLDER`):

| What             | Where                                     | Written by        |
| ---------------- | ----------------------------------------- | ----------------- |
| Reference upload | `<input>/frozen/<uuid>.png`               | `/api/uploads`    |
| Job results      | `<output>/frozen/<jobId>/<name>_…`        | ComfyUI           |
| Voice clips      | `<output>/frozen/<jobId>/voice_0000N.wav` | the voice service |

- An `assets` row stores `root` (`input` or `output`) and a `path` relative to it, with
  forward slashes. `assetFilePath()` resolves it and refuses a path that leaves the root.
- The browser only ever sees an asset **id**: `/api/media/<id>`.
- Uploads are converted to PNG in the browser and capped at 2048px a side
  (`@/libs/upload`), so ComfyUI never meets an odd format.
- An earlier result can be a reference: `LoadImage` reads from the output directory when
  the name ends in ` [output]` (`comfyImageName`).
- Asset **kinds**: `image`, `audio`. An audio asset has no pixel size; its `width` and
  `height` are 0, and its `position` is the line of the script it speaks.
- Asset **roles**: `upload` (a reference), `output` (the result), `cutout` (its
  transparent copy).
- Deleting a job removes its rows (assets cascade) and its folder. Uploads stay: other
  jobs may use them.
- The voice service only writes under the folder it was started with (`--output-root`).

## Engines on a pod

Some engines can run on a rented GPU machine (a Runpod pod) beside the PC's: set `POD_URL`
(`isPodMode` in `worker/pod.ts`). The app, Postgres, Redis, the worker and every media
file stay on the PC; the pod runs a ComfyUI, the caption service and llama-server.

- **Each job runs on one side** (`Engine.Place`, `placeOf` in `worker/place.ts`):

  | Kind                    | Where                                                                                                                                                                                                        |
  | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | Voice, Cutout           | This PC only                                                                                                                                                                                                 |
  | Image, Caption, Upscale | Either: `ImageParams.place` / `CaptionParams.place` / `UpscaleParams.place`, from the form's "Run on" switch (`PlaceSwitch`, remembered per form in the browser by `usePlace`); none (an old job) is this PC |
  | Animate, Chat           | The pod only                                                                                                                                                                                                 |
  | A message's speech      | This PC, after the pod's chat model translates it (`needsPod`)                                                                                                                                               |

  The status carries both sides: `models` / `memory` / `isComfyOnline` are this PC's,
  `podEngine` the pod's (`modelsOn(engine, place)` in `libs/place.ts` picks one). Every
  ComfyUI call takes a place (`comfyUrl`), there is a websocket to each ComfyUI,
  `claimGpu(place, user)` clears only that side's card, and a Python service is made for
  one place (`createPythonService({ place })`; Caption has one per side). Only pod work
  keeps the pod from going idle.

- **Two lanes run side by side** (`worker/index.ts`): a Redis queue each
  (`REDIS_KEYS.queues.local` / `.pod`), filled by `enqueueJobs` through `laneOf`, and a
  loop each that takes one job at a time. A job holds a lock on every GPU it uses for its
  whole run (`gpusOf`): its own side's, and both for a chat message's speech, which is
  translated on the pod and spoken here, so it waits while this PC's lane is busy. Locks
  are taken this PC's first, so the lanes can't wait on each other. ComfyUI runs are told
  apart by prompt id (`watchers` in `comfy-socket.ts`), and the status lists every running
  job (`runningJobIds`). A job on this PC doesn't wait for the pod to start, or behind a
  pod job.
- **One SSH tunnel carries the pod's engines**, each on its port moved by
  `POD_PORT_OFFSET` (`podTunnelPort`: the pod's ComfyUI on 8188 answers here on 18188), so
  this PC's ComfyUI and services keep their own ports, plus the pod's **agent**
  (`pod/agent.py`, port 8195, as it is). Nothing listens on the pod's public side: Frozen
  has no sign-in.
- **The agent does what the worker can't do from here**: starts and stops the services
  (`startPodService` / `stopPodService`, called from `createPythonService` and
  `worker/llama.ts`), lists their models (`/models`, read into `findModelFolders` and
  `findChatModels` with the same checks as on the PC), reports the pod's RAM and VRAM for
  the header, and moves media files.
- **Files cross at the same relative paths.** Before a job, `sendEngineFile` puts its
  inputs (references, a caption's image, a voice sample) in the pod's input or output
  folder; an engine is handed `engineFilePath`, the path on the pod; after it,
  `fetchEngineFile` brings each result into `COMFY_OUTPUT_DIR` here, where the app serves
  it as usual. Off a pod both are no-ops and `engineFilePath` is the local path. The pod's
  copies are a cache: deleting a job deletes the files here only.
- **Uploads are the slow way.** One TCP connection from the owner's PC to a US pod has
  moved 40 KB/s up (30 times slower than down), so a 3 MB reference takes over a minute.
  `sendEngineFile` asks the agent first (`HEAD /files/...`) and skips a file the pod
  already has at that size (an image it made, or one sent for an earlier job); an upload's
  timeout grows with its size. While a file crosses, the tunnel's status checks queue
  behind it, so a failed check then keeps the last answer (`isPodTransferring`). In pod
  mode the header's memory chip shows the pod's memory, or nothing while it doesn't
  answer.
- **The pod's ComfyUI goes quiet while it loads a big model.** A Qwen-Image edit moves 30
  GB or more of weights and reference cache in and out of VRAM, and ComfyUI then misses
  the 2.5-second status check for 2 to 9 seconds. It counts as offline only after
  `POD_COMFY_MISSES` (3) misses in a row, about 12 seconds, so the header no longer
  flickers through every edit; a pod being let go is reported offline at once.
- **The pod's disk is wiped when it stops.** `pod/setup.sh` builds the environments and
  programs once and packs them onto the global volume (`/workspace_global/frozen`), where
  the models live too; `pod/start.sh` unpacks them and starts ComfyUI and the agent. The
  volume can't hold a runnable environment (no permission bits) and can't rename
  atomically, hence the archive and its `runtime.ok` marker.
- **Models load from a copy on the pod's disk.** The volume (a FUSE mount of object
  storage, no page cache) copies a file at about 350 MB/s, but a model load's many small
  reads crawl: VoxCPM2 took 110 to 351 s, ComfyUI read an 18 GB text encoder at 40 MB/s
  (over 5 minutes; `--disable-mmap` didn't help), and the 22 GB chat model took 79 to 141
  s. Two copiers put the models on the pod's disk, each under a temporary name renamed
  into place when whole, so whatever finds a model in the copy finds it whole:
  - `pod/stage.sh` copies **ComfyUI's** files (Image's models, LoRAs, VAEs, upscaler, and
    Cutout's BiRefNet) in the background after every start. ComfyUI reads its files
    itself, through `extra_model_paths.yaml` (written by `start.sh`, the copy listed
    first), so they can't wait for a job; an image job that comes first runs from the
    volume, only slower.
  - The agent (`ModelCopies` in `pod/agent.py`) copies the **chat, caption and Animate**
    models when a job first needs them, at the owner's request (2026-12-03): they are used
    far less, and copying them all made every start copy about 9 minutes' worth. A service
    start (`POST /services/<name>/start`) answers at once and starts the process once its
    models are copied (chat: the one file; caption: every caption folder);
    `GET /services/<name>` says `copying` meanwhile, and the worker's start
    (`isPodServiceCopying`) keeps waiting, its time limit counting from the copy's end. An
    Animate run copies its files first too, as progress "Copying the models to the pod's
    disk". Copying first is quicker even the first time (a copy runs at the volume's 350
    MB/s; the 22 GB chat model loaded from the volume in 79 to 141 s), and a model that
    doesn't fit (10 GB stays free) loads from the volume. Voice models are never copied:
    Voice runs on the PC.

  Each engine looks in the copy first: the caption service through a second
  `--models-root` (the agent passes the copy, then the volume), llama-server and sd-cli
  through the agent picking the copy of their files. From the copy: the first MOSS-Image
  job took 36 s, llama-server loaded in about 9 s and VoxCPM2 in 34 s (a spoken chat
  reply: 80 s, against 523 s from the volume). `POD_DISK_GB` is 120 since Caption, Chat
  and Animate were paused and their models deleted (2026-12-14): 21 GB of runtime, 63 GB
  of ComfyUI models and room to spare. Raise it before adding models back.

- **Versions match the PC's** (pinned in `setup.sh`), so a job does the same on both.
- **Animate runs on sd-cli, not ComfyUI** (`worker/video.ts`): Sakura's MiniMax-H3 GGUFs
  in `<volume>/frozen/models/video` (`pod/download-video.sh`), sd-cli built by
  `pod/build-sdcpp.sh` onto the volume and copied to the pod's disk by `start.sh` (the
  volume can't run programs). The agent runs one job at a time (`POST /video/start`,
  `GET /video` for progress parsed from sd-cli's output, `POST /video/stop`) and writes an
  MP4 with sound, plus its frames cut out with FFmpeg when asked. Cutting the frames out
  runs `buildFrameCutoutGraph` on the pod's ComfyUI afterwards. sd-cli loads the models
  for every run (about two minutes from the volume); 2 s at 832 × 480 sampled in 96 s on
  an L40S-class card.
- **Animate and Chat run on the pod only.** Their models are too big for the PC's 16 GB
  card and live on the volume alone. Without `POD_URL`, the Animate form and the Chat page
  show `POD_ONLY_NOTES` over their submit buttons, which stay off
  (`Engine.Status.isPodMode` tells the browser), and `createJob`, `sendMessage`,
  `requestReply` and `speakMessage` refuse with the same note. A managed pod that is off
  is no reason to refuse: the job starts it, and the forms offer the models it had when
  last on.

### The worker rents the pod

With `RUNPOD_API_KEY` set (`isPodManaged`), `worker/pod-control.ts` owns the pod's life,
through Runpod's v2 API (`worker/runpod.ts`) and the `ssh` on the PATH:

- **Start** (`startPod`): rent the first free card of `POD_GPU_TYPES` (a 4xx on create
  means "not free"; the next is tried) with the global volume mounted, SSH only, and the
  `.pub` of `POD_SSH_KEY` as its key; wait for it to run; copy `APP_FILES` over (JSON on
  stdin, written by the pod's Python); run `start.sh`; open the tunnel; wait for the
  agent. Any failure lets the pod go, so a broken start never keeps billing. Concurrent
  callers share one start.
- **Before renting, the tunnel's ports must be free here** (`checkTunnelPorts`). A ComfyUI
  on this PC holds 8188; the tunnel then can't listen, and two pods were rented and let go
  before this check existed.
- **When every card is taken** (`NoGpuFreeError`), the start asks again every minute for
  up to 15 minutes (`rentWhenFree`); Runpod's 48 GB cards run out often.
- **Off means terminated**, not stopped: a stopped pod stays bound to its machine and may
  not get its GPU back, and nothing on its disk is worth keeping. The next start rents a
  new one anywhere a card is free.
- **What starts it**: the header's switch (`PodSwitch`, `switchPod` →
  `{ type: "pod", action }` on `frozen:control`), any job that needs it (`needsPod`),
  which waits as `queued` with "Starting the GPU pod" while it comes up. Nothing rents one
  when Frozen starts: the launcher used to, and stopped at the owner's request.
- **The popover lists the pod's models** (`PodModels`): every model file or folder on the
  volume, by what it is for, with how far it is copied to the pod's disk (`staging` in the
  agent's `/health`, `Engine.PodEngine.staging`): ready, a percentage while copying,
  waiting (ComfyUI's, while `stage.sh` runs), or on the volume (not needed yet, or no
  room).
- **Scripts reach the pod with LF line ends.** `copyApp` (`worker/pod-control.ts`) copies
  `APP_FILES` on every start and turns CRLF into LF on the way: a checkout on Windows can
  hand them over with CRLF, and bash then stops at `stage.sh`'s first line, so no model
  was copied to the pod's disk (found 2026-12-03). Scripts copied by hand (`cat >`) need
  LF too.
- **Setting it up keeps it on.** A build or download run by hand from
  `<volume>/frozen/setup/` (`pod/build-sdcpp.sh`, `pod/download-video.sh`, copied there
  and run with `bash`) shows in the agent's `/health` as `isSettingUp`, and the worker
  counts the pod busy meanwhile (`isPodSettingUp`), so it doesn't shut down half way for
  being idle.
- **What stops it**: the switch (also while it starts: the start stops at its next step),
  `POD_IDLE_MINUTES` with no job running or queued (`tendPod`, on every status beat, which
  also reopens a dropped tunnel), and the worker exiting: nobody would be left to let it
  go. The launcher's Quit ends the worker outright (no signal on Windows), so it runs
  `tests/pod-stop.spec.ts` first, which terminates the pod named in `frozen:pod`.
- **A restarted worker picks the pod up again** (`resumePod`): its id is in `frozen:pod`.
- **The forms keep the pod's models while it is off**: they are kept in
  `frozen:pod-models` whenever the pod is up, and read back on the next worker start.
- Each pod's host key is trusted on first use and kept in a file of its own in the temp
  folder (`knownHostsFile`), since a new pod can come up on an address an old one had.

## The GPU

- The worker reports which other programs hold VRAM (`worker/gpu.ts`, a Windows
  performance counter read through PowerShell). From 1 GB up the header warns: with a game
  open, the models spill into shared memory and a job that takes a minute takes ten. The
  same read (`readGpuProcesses`) gives ComfyUI's own share, by the process id its memory
  route reports.
- **What ComfyUI on this PC holds** is shown in the header's memory popover
  (`Engine.Status.comfyMemory`, `worker/comfy-memory.ts`). ComfyUI has no route for its
  loaded models, so Frozen adds one: `comfyui/custom_nodes/frozen_memory` answers
  `GET /frozen/memory` with its pid and each model's file, VRAM and size. The launcher
  loads it with a second `--extra-model-paths-config` (`comfyui/extra_model_paths.yaml`);
  a ComfyUI started another way has no such route, and the popover says the models can't
  be listed. "Free VRAM" sends `{ type: "comfy-free" }` and the worker calls `/free` on
  this PC's ComfyUI only: other programs and the voice service keep theirs. With "Free
  after an hour idle" on (Redis `frozen:comfy-auto-free`, on unless `"0"`), the worker
  frees it once `COMFY_IDLE_FREE_MS` after the last job on this PC started or finished.
- **The engines take turns** (`claimGpu` in `worker/service.ts`). Before a voice, caption
  or chat job the worker asks ComfyUI to drop its models (`freeComfyMemory`) and the other
  services to unload; before a ComfyUI job they all unload. Only the engines on the same
  GPU take turns: this PC's and the pod's are cleared apart (`claimGpu(place, …)`). The
  voice model takes about 4 GB and loads in a few seconds; the caption model takes about
  10 GB and half a minute; a chat model 13–14 GB with its context, and a few seconds;
  ComfyUI's take longer to come back. Jobs of one kind in a row pay nothing. A service
  with `onGpu: false` (the voice with `TTS_DEVICE=cpu`) takes no part.
