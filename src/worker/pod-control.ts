import { spawn, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

import { REDIS_KEYS } from "@/constants"
import { CAPTION, CHAT, COMFY, POD } from "@/constants/env"
import { logger } from "@/libs/logger"
import { redis } from "@/libs/redis"

import { checkPod, isPodMode, podTunnelPort } from "./pod"
import { createPod, readPod, RunpodError, terminatePod, type RunpodPod } from "./runpod"

/**
 * Whether the worker rents the GPU pod itself (a Runpod API key is set), rather than the owner running it
 * and its tunnel by hand.
 */
export const isPodManaged = isPodMode && POD.apiKey !== undefined

/**
 * The files of this project the pod runs, copied over on every start so it always runs this version.
 */
const APP_FILES = [
  "pod/agent.py",
  "pod/download.py",
  "pod/setup.sh",
  "pod/stage.sh",
  "pod/start.sh",
  "tts/server.py",
  "tts/requirements.txt",
  "caption/server.py",
  "caption/requirements.txt"
]
const REMOTE_APP = "/opt/frozen-app"

/**
 * A pod usually runs within a minute of being rented, but pulling the image onto a fresh machine can take
 * several.
 */
const BOOT_TIMEOUT_MS = 10 * 60_000
/**
 * How long a start keeps asking for a card while every one is taken, and how often.
 */
const RENT_WAIT_MS = 15 * 60_000
const RENT_RETRY_MS = 60_000
const SSH_TIMEOUT_MS = 3 * 60_000
/**
 * start.sh unpacks the runtime (about a minute) and starts ComfyUI and the agent.
 */
const START_SCRIPT_TIMEOUT_MS = 10 * 60_000
const AGENT_TIMEOUT_MS = 60_000

type Rented = {
  id: string
  host: string
  port: number
  username: string
  gpu: string
  costPerHour: number
  startedAt: number
}

type Control = {
  state: Engine.PodState
  step: string | null
  error: string | null
  rented: Rented | null
  tunnel: ChildProcess | null
  /**
   * The last lines the tunnel printed, to say why it closed.
   */
  tunnelLog: string[]
  lastActiveAt: number
  starting: Promise<void> | null
  stopping: Promise<void> | null
  /**
   * Set when the owner switches the pod off while it starts: the start stops at its next step.
   */
  isStartCanceled: boolean
}

const control: Control = {
  state: "off",
  step: null,
  error: null,
  rented: null,
  tunnel: null,
  tunnelLog: [],
  lastActiveAt: Date.now(),
  starting: null,
  stopping: null,
  isStartCanceled: false
}

let onChange: () => void = () => undefined

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/**
 * Has the worker report its status whenever the pod changes, so the header follows at once.
 */
export function setPodListener(listener: () => void) {
  onChange = listener
}

/**
 * Ends a start that was switched off meanwhile, between two of its steps.
 */
class StartCanceledError extends Error {}

function setStep(step: string | null) {
  if (step && control.state === "starting" && control.isStartCanceled) {
    throw new StartCanceledError("Switched off while it started")
  }
  control.step = step
  if (step) logger(`Pod: ${step}`)
  onChange()
}

function sshKeyPath() {
  if (POD.sshKey && /^ssh-/.test(POD.sshKey)) {
    throw new Error(
      "POD_SSH_KEY holds a key; it takes the path of the private key file. Leave it empty for ~/.ssh/id_ed25519"
    )
  }
  return POD.sshKey ?? path.join(os.homedir(), ".ssh", "id_ed25519")
}

/**
 * Each pod gets a new host key. Trusting the first one per pod (and only that pod) keeps a later
 * connection to the same pod honest without tripping over a reused address.
 */
function knownHostsFile(id: string) {
  return path.join(os.tmpdir(), `frozen-pod-${id}.known_hosts`)
}

function sshArgs(rented: Rented) {
  return [
    "-i",
    sshKeyPath(),
    "-p",
    String(rented.port),
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    `UserKnownHostsFile=${knownHostsFile(rented.id)}`,
    "-o",
    "ConnectTimeout=10",
    `${rented.username}@${rented.host}`
  ]
}

/**
 * Runs one command on the pod over SSH.
 *
 * @param input - Written to the command's stdin
 * @returns Its exit code and the last lines it printed
 */
function runOnPod(rented: Rented, command: string, timeoutMs: number, input?: string) {
  return new Promise<{ code: number | null; output: string[] }>((resolve) => {
    const child = spawn("ssh", [...sshArgs(rented), command], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    })
    let output: string[] = []
    const remember = (chunk: Buffer) => {
      const lines = chunk.toString("utf8").split(/\r?\n/).filter(Boolean)
      output = [...output, ...lines].slice(-20)
    }
    child.stdout.on("data", remember)
    child.stderr.on("data", remember)
    child.on("error", (error) => remember(Buffer.from(error.message)))

    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, output })
    })
    child.stdin.end(input ?? "")
  })
}

async function saveRentedId(id: string | null) {
  const client = await redis()
  if (id) await client.set(REDIS_KEYS.pod, id)
  else await client.del(REDIS_KEYS.pod)
}

function toRented(pod: RunpodPod, startedAt: number): Rented | null {
  if (pod.status !== "RUNNING" || !pod.ssh.direct) return null
  return {
    id: pod.id,
    host: pod.ssh.direct.host,
    port: pod.ssh.direct.port,
    username: pod.ssh.direct.username,
    gpu: pod.gpu?.id.replace(/^NVIDIA /, "") ?? "GPU",
    costPerHour: pod.cost,
    startedAt
  }
}

/**
 * Rents the first card of `POD_GPU_TYPES` that is free. A card that isn't is a refusal from Runpod (a 4xx);
 * the next one is tried.
 *
 * @throws {Error} When none of them is free, with what Runpod said about each
 */
async function rentFirstFree(publicKey: string, volumeId: string) {
  const refusals: string[] = []
  for (const gpuType of POD.gpuTypes) {
    setStep(`Renting a GPU: trying ${gpuType.replace(/^NVIDIA /, "")}`)
    try {
      return await createPod(gpuType, volumeId, publicKey)
    } catch (error) {
      if (
        !(error instanceof RunpodError) ||
        error.status >= 500 ||
        error.status === 401
      ) {
        throw error
      }
      refusals.push(`${gpuType}: ${error.message}`)
    }
  }
  throw new NoGpuFreeError(["No GPU is free right now.", ...refusals].join("\n"))
}

/**
 * None of the cards of `POD_GPU_TYPES` was free.
 */
class NoGpuFreeError extends Error {}

/**
 * `rentFirstFree`, tried again every minute while every card is taken: cards come free all the time, and a
 * start the owner asked for (or the launcher did) should wait a while rather than fail at once.
 *
 * @throws {NoGpuFreeError} When none came free within `RENT_WAIT_MS`
 */
async function rentWhenFree(publicKey: string, volumeId: string) {
  const deadline = Date.now() + RENT_WAIT_MS
  while (true) {
    try {
      return await rentFirstFree(publicKey, volumeId)
    } catch (error) {
      if (!(error instanceof NoGpuFreeError) || Date.now() > deadline) throw error
    }

    const minutesLeft = Math.ceil((deadline - Date.now()) / 60_000)
    setStep(`No GPU is free; trying again every minute (${minutesLeft} min more)`)
    const retryAt = Date.now() + RENT_RETRY_MS
    while (Date.now() < retryAt) {
      if (control.isStartCanceled)
        throw new StartCanceledError("Switched off while it started")
      await delay(2_000)
    }
  }
}

async function waitUntilRunning(id: string) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (control.isStartCanceled)
      throw new StartCanceledError("Switched off while it started")
    const pod = await readPod(id)
    const rented = toRented(pod, Date.now())
    if (rented) return rented
    if (
      pod.status === "ERROR" ||
      pod.status === "TERMINATED" ||
      pod.status === "EXITED"
    ) {
      throw new Error(`The pod stopped while it booted (${pod.status})`)
    }
    await delay(3_000)
  }
  throw new Error("The pod didn't boot within 10 minutes")
}

async function waitForSsh(rented: Rented) {
  const deadline = Date.now() + SSH_TIMEOUT_MS
  let last: string[] = []
  while (Date.now() < deadline) {
    if (control.isStartCanceled)
      throw new StartCanceledError("Switched off while it started")
    const answer = await runOnPod(rented, "true", 20_000)
    if (answer.code === 0) return
    last = answer.output
    await delay(3_000)
  }
  throw new Error(["The pod doesn't let SSH in.", ...last].join("\n"))
}

/**
 * Copies this project's pod scripts and services over, in one connection: a JSON object of file contents
 * on stdin, written out by the pod's Python.
 */
async function copyApp(rented: Rented) {
  // Linux line ends whatever this PC's checkout has: bash stops at a CRLF script's first line
  const files = Object.fromEntries(
    APP_FILES.map((file) => [
      file,
      fs.readFileSync(path.resolve(file), "utf8").replaceAll("\r\n", "\n")
    ])
  )
  const writer = [
    "import json, pathlib, sys",
    `root = pathlib.Path('${REMOTE_APP}')`,
    "for name, text in json.loads(sys.stdin.buffer.read()).items():",
    "    target = root / name",
    "    target.parent.mkdir(parents=True, exist_ok=True)",
    "    target.write_text(text, encoding='utf-8')"
  ].join("\n")
  const command = `python3 -c "${writer.replaceAll('"', '\\"')}"`

  const answer = await runOnPod(rented, command, 60_000, JSON.stringify(files))
  if (answer.code !== 0) {
    throw new Error(
      ["Frozen's files couldn't be copied to the pod.", ...answer.output].join("\n")
    )
  }
}

async function runStartScript(rented: Rented) {
  const answer = await runOnPod(
    rented,
    `bash ${REMOTE_APP}/pod/start.sh`,
    START_SCRIPT_TIMEOUT_MS
  )
  if (answer.code !== 0) {
    throw new Error(["The engines didn't start on the pod.", ...answer.output].join("\n"))
  }
}

/**
 * The ports the tunnel carries, as `{ local, remote }`. The pod's engines listen on the ports they would
 * have here and come out moved by `POD_PORT_OFFSET` (`podTunnelPort`), so this PC's own ComfyUI and
 * services keep theirs. The agent is reached at `POD_URL` as it is. Voice runs on this PC only, so its port
 * isn't carried.
 */
function tunnelPorts() {
  const engines = [Number(new URL(COMFY.url).port || 80), CAPTION.port, CHAT.port]
  const agent = Number(new URL(POD.url ?? "http://127.0.0.1:8195").port || 80)

  return [
    ...engines.map((remote) => ({ local: podTunnelPort(remote), remote })),
    { local: agent, remote: agent }
  ]
}

/**
 * Makes sure nothing on this PC holds a port the tunnel needs, before a pod is paid for: the worker would
 * talk to whatever holds it instead of the pod's engine.
 *
 * @throws {Error} Naming the port that is taken
 */
async function checkTunnelPorts() {
  for (const { local: port } of tunnelPorts()) {
    const isFree = await new Promise<boolean>((resolve) => {
      const probe = net.createServer()
      probe.once("error", () => resolve(false))
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)))
    })
    if (!isFree) {
      throw new Error(
        `Port ${port} is taken on this PC, so the tunnel can't use it. Another program, or a tunnel left from an earlier worker? Stop it and start the pod again.`
      )
    }
  }
}

function openTunnel(rented: Rented) {
  closeTunnel()
  control.tunnelLog = []

  const forwards = tunnelPorts().flatMap(({ local, remote }) => [
    "-L",
    `127.0.0.1:${local}:127.0.0.1:${remote}`
  ])
  const tunnel = spawn(
    "ssh",
    [
      "-N",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      ...forwards,
      ...sshArgs(rented)
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }
  )
  tunnel.stderr.on("data", (chunk: Buffer) => {
    const lines = chunk
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      // The header's status asks each service's port every beat, and one that isn't started yet on the pod
      // refuses: ssh says so for every ask, which is no news
      .filter(
        (line) => line && !/open failed: connect failed: Connection refused/.test(line)
      )
    if (lines.length === 0) return

    for (const line of lines) logger(`Pod tunnel: ${line}`)
    control.tunnelLog = [...control.tunnelLog, ...lines].slice(-5)
  })
  tunnel.on("exit", () => {
    if (control.tunnel === tunnel) control.tunnel = null
  })
  control.tunnel = tunnel
}

function closeTunnel() {
  control.tunnel?.kill()
  control.tunnel = null
}

async function waitForAgent() {
  const deadline = Date.now() + AGENT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (await checkPod()) return
    // A tunnel that ended won't come back by waiting: say why it ended
    if (!control.tunnel) {
      throw new Error(["The tunnel to the pod closed.", ...control.tunnelLog].join("\n"))
    }
    await delay(1_000)
  }
  throw new Error("The pod's agent doesn't answer through the tunnel")
}

/**
 * Everything after the pod runs: SSH, this project's files, the engines, the tunnel.
 */
async function connect(rented: Rented) {
  control.rented = rented
  setStep("Connecting")
  await waitForSsh(rented)
  setStep("Copying Frozen's scripts")
  await copyApp(rented)
  setStep("Starting the engines")
  await runStartScript(rented)
  setStep("Opening the tunnel")
  openTunnel(rented)
  await waitForAgent()
}

async function runStart() {
  if (control.stopping) await control.stopping
  if (control.state === "on") return

  control.state = "starting"
  control.error = null
  control.isStartCanceled = false
  let id: string | null = null

  try {
    if (!POD.volumeId) throw new Error("No global volume is set (POD_VOLUME_ID)")
    const publicKey = fs.readFileSync(`${sshKeyPath()}.pub`, "utf8").trim()
    await checkTunnelPorts()

    const created = await rentWhenFree(publicKey, POD.volumeId)
    id = created.id
    await saveRentedId(id)
    logger(`Pod: rented ${id} (${created.gpu?.id ?? "GPU"}, $${created.cost}/h)`)

    setStep("Waiting for the pod to boot")
    await connect(await waitUntilRunning(id))

    control.state = "on"
    control.lastActiveAt = Date.now()
    setStep(null)
    logger("Pod: ready")
  } catch (error) {
    const isCanceled = error instanceof StartCanceledError
    control.error = isCanceled ? null : messageOf(error)
    logger(
      `Pod: the start ${isCanceled ? "was canceled" : `failed: ${messageOf(error)}`}`
    )
    closeTunnel()
    // A pod that can't be used must not keep billing
    if (id) await terminatePod(id).catch(() => undefined)
    await saveRentedId(null).catch(() => undefined)
    control.rented = null
    control.state = "off"
    setStep(null)
    throw error
  }
}

/**
 * Rents a pod and brings the engines up on it, or waits for the start already under way. Resolves at once
 * when it is on.
 *
 * @throws {Error} When no card is free or the pod doesn't come up; nothing is left rented then
 */
export function startPod() {
  if (control.state === "on") return Promise.resolve()

  control.starting ??= runStart().finally(() => {
    control.starting = null
  })
  return control.starting
}

async function runStop() {
  if (control.starting) {
    control.isStartCanceled = true
    await control.starting.catch(() => undefined)
  }

  const client = await redis()
  const id = control.rented?.id ?? (await client.get(REDIS_KEYS.pod))
  if (id) await letGo(id)
}

/**
 * Terminates a pod and forgets it.
 */
async function letGo(id: string) {
  control.state = "stopping"
  setStep("Letting the GPU go")
  closeTunnel()
  try {
    await terminatePod(id)
  } catch (error) {
    // Already gone is fine; anything else leaves it rented, so say so
    if (!(error instanceof RunpodError && error.status === 404)) {
      control.error = `The pod couldn't be let go: ${messageOf(error)}`
      logger(`Pod: ${control.error}`)
    }
  }
  fs.rmSync(knownHostsFile(id), { force: true })
  await saveRentedId(null)
  control.rented = null
  control.state = "off"
  setStep(null)
  logger("Pod: let go")
}

/**
 * Lets the pod go (terminates it): billing for the GPU ends, the models stay on the global volume.
 */
export function stopPod() {
  control.stopping ??= runStop().finally(() => {
    control.stopping = null
  })
  return control.stopping
}

/**
 * Picks up a pod a previous worker rented, when it is still running: a worker that restarts doesn't pay
 * for a second one. A pod that isn't usable any more is let go.
 */
export async function resumePod() {
  if (!isPodManaged) return

  const client = await redis()
  const id = await client.get(REDIS_KEYS.pod)
  if (!id) return

  // A job that arrives meanwhile waits for this instead of renting a second pod
  control.starting ??= runResume(id).finally(() => {
    control.starting = null
  })
  return control.starting
}

async function runResume(id: string) {
  control.state = "starting"
  control.isStartCanceled = false
  try {
    const rented = toRented(await readPod(id), Date.now())
    if (!rented) throw new Error("It isn't running")
    await connect(rented)
    control.state = "on"
    control.lastActiveAt = Date.now()
    setStep(null)
    logger(`Pod: picked up ${id} again`)
  } catch (error) {
    logger(
      `Pod: the one left from before can't be used (${messageOf(error)}); letting it go`
    )
    // Not through stopPod, which would wait for this very start to end
    await letGo(id)
  }
}

/**
 * Called on every status beat: keeps the tunnel open while the pod is on, and lets the pod go once nothing
 * has run or waited for `POD_IDLE_MINUTES`.
 *
 * @param isBusy - Whether a job is running or waiting
 */
export async function tendPod(isBusy: boolean) {
  if (!isPodManaged || control.state !== "on" || !control.rented) return

  if (isBusy) {
    control.lastActiveAt = Date.now()
  } else if (Date.now() - control.lastActiveAt > POD.idleMinutes * 60_000) {
    logger(`Pod: idle for ${POD.idleMinutes} minutes`)
    await stopPod()
    return
  }

  if (!control.tunnel) {
    logger("Pod: the tunnel dropped; opening it again")
    openTunnel(control.rented)
  }
}

/**
 * The pod as the header shows it, or `null` when the worker doesn't manage one.
 *
 * @param isBusy - Whether a job is running or waiting: the idle countdown only runs while nothing is
 */
export function describePodControl(isBusy: boolean): Engine.Pod | null {
  if (!isPodManaged) return null

  const rented = control.state === "on" ? control.rented : null
  return {
    state: control.state,
    step: control.step,
    error: control.error,
    gpu: control.rented?.gpu ?? null,
    costPerHour: control.rented?.costPerHour ?? null,
    startedAt: control.rented?.startedAt ?? null,
    idleOffAt: rented && !isBusy ? control.lastActiveAt + POD.idleMinutes * 60_000 : null,
    idleMinutes: POD.idleMinutes
  }
}
