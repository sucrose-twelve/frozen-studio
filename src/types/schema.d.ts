declare namespace Media {
  export type JobKind =
    "image" | "video" | "cutout" | "upscale" | "voice" | "caption" | "chat" | "speech"

  /**
   * The forms of the studio page: one per kind that makes something new, and Tools, which works on images
   * that already exist (cutout and upscale jobs). A caption job has a page of its own; a chat job (one
   * reply) and a speech job (a reply spoken aloud) belong to the Chat page.
   */
  export type StudioMode = "image" | "video" | "voice" | "tools"

  /**
   * What the Tools form does to the images it is given: one kind of job per tool.
   */
  export type ImageTool = Extract<JobKind, "cutout" | "upscale">

  export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "canceled"

  export type AssetKind = "image" | "video" | "audio"

  /**
   * What the gallery shows at a time: one kind of result, or the cutouts, which are images but are kept
   * apart from the images they were cut from.
   */
  export type GalleryKind = AssetKind | "cutout"

  /**
   * What an asset is to its job:
   *
   * - `upload`: a reference image the user added (no job made it)
   * - `output`: the result itself: an image, a video, or one spoken line
   * - `cutout`: an image with its background removed (transparent PNG)
   * - `frame`: one frame of a video, kept for sprite sheets
   */
  export type AssetRole = "upload" | "output" | "cutout" | "frame"

  /**
   * Which ComfyUI directory `assets.path` is relative to.
   */
  export type AssetRoot = "input" | "output"

  export type Aspect = "1:1" | "3:4" | "2:3" | "9:16" | "4:3" | "3:2" | "16:9"

  export type ImageTier = "standard" | "large" | "extra"

  /**
   * The model families the Image form can run. Each has its own text encoder, VAE and workflow; which one
   * a model file belongs to is read from its name (`imageFamily`).
   */
  export type ImageFamily = "qwen" | "moss" | "anima"

  /**
   * Samplers offered for image jobs, by the names ComfyUI gives them.
   */
  export type ImageSampler = "euler_ancestral" | "euler" | "dpmpp_2m" | "er_sde"

  export type ImageParams = {
    kind: "image"
    model: string
    /**
     * Where it runs. Jobs from before there was a choice have none, and run on this PC.
     */
    place?: Engine.Place
    /**
     * The text encoder that reads the prompt (one of `Engine.Models.image.textEncoders`). Jobs from before
     * there was a choice have none, and run on the first one installed.
     */
    textEncoder?: string
    negative: string
    /**
     * `null` follows the first reference image, so `width` / `height` are `null` too.
     */
    aspect: Aspect | null
    tier: ImageTier
    width: number | null
    height: number | null
    count: number
    steps: number
    cfg: number
    /**
     * `null` leaves the choice to the mode (`IMAGE_DEFAULT_SAMPLERS`). Jobs from before the option existed
     * have no value at all, which means the same.
     */
    sampler?: ImageSampler | null
    /**
     * A LoRA applied to the model (one of its family's `loras`), and how strongly. `null`, or no value on
     * jobs from before the option existed, runs the model as it is.
     */
    lora?: { name: string; strength: number } | null
    /**
     * How much of the reference image a redraw draws anew (`REDRAW_DENOISE`), for a family that redraws
     * (Anima) and was given one. `null`, or no value on other jobs and on jobs from before the option
     * existed, draws the whole picture.
     */
    denoise?: number | null
    seed: number
    shouldRemoveBackground: boolean
  }

  export type VideoResolution = 480 | 720

  /**
   * A video job animates its one reference image, or makes a video from the prompt alone, on MiniMax-H3
   * (sd-cli on the pod). The video has sound.
   *
   * - `seconds` is the length asked for, in one pass (`videoFrames`)
   * - `aspect` is used when there is no reference; otherwise the image decides the shape
   * - `isStaticCamera` adds a request for a camera that does not move to the prompt
   * - `hasSound` decodes the soundtrack the model makes with the picture; without it the video is silent.
   *   Jobs from before there was a choice have none, and had sound
   * - `shouldSaveFrames` also keeps every frame as a PNG (role `frame`) for sprite sheets, cut out when
   *   `shouldRemoveBackground` is set. The video itself always keeps its background
   */
  export type VideoParams = {
    kind: "video"
    model: string
    seconds: number
    resolution: VideoResolution
    aspect: Aspect
    isStaticCamera: boolean
    hasSound?: boolean
    steps: number
    seed: number
    shouldSaveFrames: boolean
    shouldRemoveBackground: boolean
  }

  export type CutoutParams = {
    kind: "cutout"
  }

  /**
   * An upscale job enlarges its one input image with the upscale model and brings it to `width` ×
   * `height` (`upscaleSize`), the size its file comes out at.
   */
  export type UpscaleParams = {
    kind: "upscale"
    width: number
    height: number
    /**
     * Where it runs. Jobs from before there was a choice have none, and ran on this PC.
     */
    place?: Engine.Place
  }

  /**
   * The families of voice model. They differ in what a description can ask for and whether they can clone
   * a recording, and each is loaded and spoken with in its own way; which one a model folder belongs to is
   * read from its name (`voiceFamily`). `qwen` is Qwen3-TTS VoiceDesign, which only makes voices up, and
   * `qwen-base` Qwen3-TTS Base, which only clones.
   */
  export type VoiceFamily = "qwen" | "qwen-base" | "voxcpm"

  /**
   * A voice job speaks its prompt, one clip per line.
   */
  export type VoiceParams = {
    kind: "voice"
    model: string
    /**
     * The preset the description came from (`VOICE_PRESETS`), or `"custom"` when it was edited.
     */
    voice: string
    /**
     * What the model is told about the speaker. This is what shapes the voice; how much of it a model
     * takes in depends on its family.
     */
    description: string
    seed: number
    /**
     * What is said in the recording the voice is cloned from (the job's one input, an audio upload), which
     * makes the clone closer. Empty when not given, or when there is no recording; missing on older jobs.
     */
    referenceText?: string
  }

  /**
   * What a caption job writes about its image:
   *
   * - `prompts`: a description, and a positive and a negative prompt that ask for the image again
   * - `answer`: whatever the job's prompt asks for, as plain text
   */
  export type CaptionMode = "prompts" | "answer"

  /**
   * How a caption job writes its positive prompt: a paragraph (what Qwen-Image reads best) or a
   * list of tags.
   */
  export type CaptionStyle = "prose" | "tags"

  /**
   * A caption job has a vision-language model read its one reference image. What the user tells the model
   * is the job's prompt: an instruction to follow in `prompts` mode (optional), the thing to answer in
   * `answer` mode. It has no seed: the model decodes greedily, so the same image and settings give the same
   * text.
   */
  export type CaptionParams = {
    kind: "caption"
    model: string
    /**
     * Where it runs. Jobs from before there was a choice have none, and run on this PC.
     */
    place?: Engine.Place
    mode: CaptionMode
    /**
     * Only used in `prompts` mode.
     */
    style: CaptionStyle
  }

  /**
   * Who wrote a chat message: the user, or the character (the model).
   */
  export type ChatRole = "user" | "assistant"

  /**
   * How a chat's replies are sampled. The names follow llama.cpp's `/completion` options.
   *
   * - `minP`: drops tokens far less likely than the best one, which keeps a high temperature coherent
   * - `repeatPenalty`: a light push against repeating recent tokens
   * - `dryMultiplier`: DRY, which penalises repeating a whole run of text seen earlier in the chat (the same
   *   sign-off line at the end of every reply); 0 turns it off
   * - `maxTokens`: the longest a reply can get
   */
  export type ChatSampling = {
    temperature: number
    minP: number
    repeatPenalty: number
    dryMultiplier: number
    maxTokens: number
  }

  /**
   * What a chat runs on, kept with the chat and changed from its page.
   */
  export type ChatSettings = {
    model: string
    sampling: ChatSampling
  }

  /**
   * A chat job writes one reply: the assistant message `messageId` in chat `chatId`, which the app saved
   * empty when it queued the job. The prompt is built by the worker from the chat itself, so `jobs.prompt`
   * stays empty.
   */
  export type ChatParams = {
    kind: "chat"
    model: string
    chatId: string
    messageId: string
    sampling: ChatSampling
  }

  /**
   * The language a character speaks in: Japanese, translated from what it writes, or the language it
   * writes in.
   */
  export type SpeechLanguage = "ja" | "original"

  /**
   * How a chat character sounds. The voice is made up once from `description` into a sample clip
   * (`sampleAssetId`), and every message after that clones the sample, so the character keeps one voice.
   * Only VoxCPM2 can clone; with the other voice models each message is made up afresh from the
   * description.
   */
  export type CharacterVoice = {
    model: string
    description: string
    language: SpeechLanguage
    seed: number
    sampleAssetId: string | null
  }

  /**
   * A speech job speaks one chat message aloud, or with `messageId` null makes a character's voice sample.
   * The spoken text is the message's dialogue, translated by `chatModel` (the chat's model) when the
   * character speaks Japanese, and kept on the message (`chat_messages.speech_text`).
   */
  export type SpeechParams = {
    kind: "speech"
    model: string
    characterId: string
    messageId: string | null
    description: string
    language: SpeechLanguage
    seed: number
    chatModel: string | null
  }

  export type JobParams =
    | ImageParams
    | VideoParams
    | CutoutParams
    | UpscaleParams
    | VoiceParams
    | CaptionParams
    | ChatParams
    | SpeechParams

  /**
   * What a caption job wrote. It is text, not a file, so it is kept on the job (`jobs.result`) instead of
   * as an asset.
   *
   * - `description`: what is in the image, in full sentences. For an `answer` job, the model's reply
   * - `positive`: a prompt that asks for the image again. Empty for an `answer` job
   * - `negative`: what to keep out. The model can't see this in the image; it is its advice for the kind
   *   of image, and empty when it gave none
   */
  export type Caption = {
    description: string
    positive: string
    negative: string
  }
}

declare namespace Engine {
  /**
   * Where an engine runs: on this PC, or on the GPU pod (`POD_URL`). Voice and Cutout run here only, Animate
   * and Chat on the pod only, and Image and Caption on either, as their form says.
   */
  export type Place = "local" | "pod"

  /**
   * What the worker found installed, per job kind: model files in ComfyUI, and the text-to-speech and
   * captioning engines beside this project. `null` means that kind can't run yet.
   */
  export type Models = {
    /**
     * The families that have everything they need, each with at least one model. `null` when none has.
     */
    image: Partial<Record<Media.ImageFamily, ImageModels>> | null
    video: VideoModels | null
    cutout: { model: string } | null
    /**
     * The model that enlarges an image job's results when it asks to be upscaled.
     */
    upscale: { model: string } | null
    voice: { models: string[] } | null
    caption: { models: string[] } | null
    /**
     * The GGUF files llama.cpp can run for the Chat page.
     */
    chat: { models: string[] } | null
  }

  /**
   * What one image model family has installed.
   *
   * - `textEncoders` has at least one name, and the first is the one a job gets when it names none
   * - `loras` are the LoRAs made for this family that the user can pick; it is empty when there are none
   * - `editLora` is the LoRA a family needs before it can take reference images (MOSS-Image). `null`
   *   when it isn't installed, and for a family that edits without one or only redraws (Anima)
   */
  export type ImageModels = {
    models: string[]
    textEncoders: string[]
    vae: string
    loras: string[]
    editLora: string | null
  }

  /**
   * What MiniMax-H3 has on the pod (`models/video`, for sd-cli): at least one denoiser (each is one choice
   * in the Animate form), its Qwen3-VL text encoder, its video VAE and, for sound, its audio VAE.
   */
  export type VideoModels = {
    models: string[]
    textEncoder: string
    vae: string
    /**
     * The sound's VAE. Without one the video is silent.
     */
    audioVae: string | null
  }

  /**
   * Another program holding VRAM, e.g. a game. ComfyUI can't see it on Windows and overfills the card.
   */
  export type VramUser = {
    name: string
    gigabytes: number
  }

  /**
   * One model ComfyUI on this PC holds, as Frozen's memory route reports it
   * (`comfyui/custom_nodes/frozen_memory`): its file, or its class for one without a file (the KV cache),
   * and how much of it is in VRAM out of its whole size, in bytes. Under dynamic VRAM loading only part of
   * a model may be in VRAM.
   */
  export type ComfyModelMemory = {
    name: string
    vram: number
    size: number
  }

  /**
   * What ComfyUI on this PC holds, for the memory popover. Only Frozen's own ComfyUI: freeing it lets go of
   * its models and nothing else on the card.
   *
   * - `vram`: bytes its process holds on the GPU, from Windows' counter; `null` when that can't be read
   * - `models`: the models it holds; `null` without Frozen's memory route (a ComfyUI started another way)
   * - `isAutoFree`: whether it lets them go after `COMFY_IDLE_FREE_MS` with no job on this PC
   * - `freeAt`: when that happens next; `null` when it won't (switched off, nothing held, a job running)
   * - `isBusy`: a job is running on this PC, so they can't be let go now
   */
  export type ComfyMemory = {
    vram: number | null
    models: ComfyModelMemory[] | null
    isAutoFree: boolean
    freeAt: number | null
    isBusy: boolean
  }

  /**
   * How a program the worker depends on is doing:
   *
   * - `online`: it answers
   * - `loaded`: a Python service that answers and holds its model in VRAM
   * - `standby`: a Python service that isn't running; the worker starts it for the first job that needs it
   * - `offline`: it should answer and doesn't
   */
  export type ServiceState = "online" | "loaded" | "standby" | "offline"

  /**
   * One program in the header's status list, as the worker last saw it.
   */
  export type Service = {
    name: string
    state: ServiceState
    /**
     * Where it listens, e.g. `127.0.0.1:8188`.
     */
    address: string
  }

  /**
   * How much of a memory is taken, in bytes.
   */
  export type MemoryUsage = {
    used: number
    total: number
  }

  /**
   * The machine's memory as the worker last read it. `vram` is `null` when `nvidia-smi` can't be run.
   */
  export type Memory = {
    ram: MemoryUsage
    vram: MemoryUsage | null
  }

  /**
   * The engines on the GPU pod as the worker last saw them.
   *
   * - `models` are what the pod has, kept while it is off (a job queued then starts it)
   * - `memory` is the pod's RAM and VRAM, `null` while it doesn't answer
   * - `staging` is how far each model is copied to the pod's disk, empty while it doesn't answer
   */
  export type PodEngine = {
    isComfyOnline: boolean
    models: Models
    memory: Memory | null
    staging: PodModelCopy[]
  }

  /**
   * How far one model is copied from the global volume to the pod's disk, where it loads fast. ComfyUI's
   * are copied by `stage.sh` after every start; the chat, caption and Animate models by the agent when a
   * job first needs them.
   *
   * - `ready`: whole on the pod's disk
   * - `copying`: being copied, `copied` of `size` bytes so far
   * - `waiting`: one of ComfyUI's, not yet copied; the copying is still going
   * - `volume`: not on the pod's disk: no job has needed it yet, or there was no room for it
   *
   * `kind` is its folder under `models/` (`comfyui`, `chat`, `caption`, `video`), `path` its file or
   * folder in there (a ComfyUI file keeps its subfolder: `vae/flux2-vae.safetensors`).
   */
  export type PodModelCopy = {
    kind: string
    path: string
    size: number
    state: "ready" | "copying" | "waiting" | "volume"
    copied: number | null
  }

  /**
   * What the worker writes to Redis every few seconds. A missing key means the worker isn't running.
   *
   * `services` are the programs the worker reached on its last check: ComfyUI, Postgres, Redis and the
   * Python services.
   */
  export type Status = {
    isComfyOnline: boolean
    models: Models
    vramUsers: VramUser[]
    services: Service[]
    /**
     * This PC's RAM and VRAM.
     */
    memory: Memory
    /**
     * What ComfyUI on this PC holds, `null` while it is offline.
     */
    comfyMemory: ComfyMemory | null
    /**
     * Whether a GPU pod is set up (`POD_URL`). Animate and Chat run there only.
     */
    isPodMode: boolean
    /**
     * The engines on the GPU pod, or `null` without one set up.
     */
    podEngine: PodEngine | null
    /**
     * The GPU pod the worker manages, or `null` when it doesn't manage one.
     */
    pod: Pod | null
    /**
     * The jobs running now: one per lane at most (this PC's, the pod's).
     */
    runningJobIds: string[]
    queued: number
    updatedAt: number
  }

  /**
   * What a browser hears about a job when it is queued, before it has loaded the job itself: its kind,
   * and where it runs.
   */
  export type JobBrief = {
    id: string
    kind: Media.JobKind
    /**
     * Where it runs, for the canvas while it waits or runs (`JobProgress`): `null` without a pod set up,
     * where everything runs on this PC.
     */
    place: Place | null
  }

  export type Progress = {
    label: string
    value: number
    max: number
  }

  /**
   * What `/api/events` streams to the browser.
   */
  export type Event =
    | {
        type: "job"
        id: string
        status: Media.JobStatus
        error?: string
        /**
         * Sent with `queued`, so a page can name a job it has never loaded.
         */
        brief?: JobBrief
      }
    | ({ type: "progress"; id: string } & Progress)
    | { type: "engine"; engine: Status }
    /**
     * A chat reply while it is written: the whole text so far, so a page that opens mid-reply catches up from
     * the next event. `id` is the chat job's.
     */
    | { type: "chat"; id: string; messageId: string; text: string }

  /**
   * What the app tells the worker over Redis: stop a job, or switch the GPU pod on or off.
   */
  export type Control =
    | { type: "cancel"; id: string }
    | { type: "pod"; action: "start" | "stop" }
    | { type: "comfy-free" }
    | { type: "comfy-auto-free"; isOn: boolean }

  /**
   * Where the rented GPU pod is in its life. `off` means none is rented (nothing is billed for compute).
   */
  export type PodState = "off" | "starting" | "on" | "stopping"

  /**
   * The GPU pod as the header's switch shows it. Only in the status when the worker manages a pod
   * (`RUNPOD_API_KEY` is set).
   */
  export type Pod = {
    state: PodState
    /**
     * What it is doing while it starts or stops ("Renting a GPU"), or `null`.
     */
    step: string | null
    /**
     * Why the last start failed, until the next one.
     */
    error: string | null
    /**
     * The card it got and what it costs, while one is rented.
     */
    gpu: string | null
    costPerHour: number | null
    /**
     * When it was rented, and when it switches itself off if nothing happens before then (epoch ms).
     */
    startedAt: number | null
    idleOffAt: number | null
    idleMinutes: number
  }
}
