import { uiText as __uiText, formatUi, uiPlural as __uiPlural } from '../lib/i18n'
import { create } from 'zustand'
import { useMachineStore } from '../store'
import { useGCodeStore } from './gcode'
import { becameDoorReady, isDoorBlocked } from '../lib/door'
import {
  getLastDisconnectReason,
  isResponseTrafficQuiescent,
  isResponseTrafficSuspended,
  isSocketOpen,
  isStreamTransportWritable,
  onLine,
  onSessionTaken,
  onSoftReset,
  requestPark,
  resumeResponseTraffic,
  sendExclusiveResponseCommand,
  sendRealtimeNow,
  sendStreamRaw,
  trySuspendResponseTraffic,
} from '../lib/ws'

export type SenderPhase = 'idle' | 'streaming' | 'paused' | 'draining' | 'completed' | 'aborted' | 'error'

export function isActiveStreamPhase(phase: SenderPhase) {
  return phase === 'streaming' || phase === 'paused' || phase === 'draining'
}

type StreamBarrier = 'pause' | 'tool-change' | 'end' | null

interface StreamBlock {
  command: string
  sourceLine: number
  wireBytes: number
  barrier: StreamBarrier
  hasMotion: boolean
}

interface SenderState {
  phase: SenderPhase
  fileName: string | null
  showRuntimeEstimate: boolean
  jobId: number
  acceptedLine: number | null
  failureLine: number | null
  failureLineSource: 'position' | 'acknowledged' | null
  totalSourceLines: number
  completedBlocks: number
  totalBlocks: number
  notice: string | null
  error: string | null
  start: (text: string, fileName: string, options?: {
    showRuntimeEstimate?: boolean
    pluginStartCheck?: () => boolean
  }) => boolean
  pause: () => void
  park: () => void
  resume: () => boolean
  abort: () => void
  dismiss: () => void
}

// FluidNC's WebSocket channel advertises 256 receive bytes (WSChannel.h).
// Leave one byte spare. The old serial-sized window serialized six-axis lines
// behind individual network round trips, starving short robot motion blocks.
const STREAM_WINDOW_BYTES = 255
//Bound response count as well as byte count so a burst of tiny commands cannot fill it with `ok`s.
const STREAM_WINDOW_BLOCKS = 8
const MAX_COMMAND_BYTES = 240
const TOOL_CHANGE_SETTLE_MS = 300
const DRAIN_IDLE_GRACE_MS = 1500
const PROGRESS_PUBLISH_MS = 100
const STREAM_PREPARE_TIMEOUT_MS = 5000
const TRANSPORT_RETRY_MS = 10
const LOST_ACK_IDLE_GRACE_MS = 3000

interface PendingBlock {
  block: StreamBlock
}

let blocks: StreamBlock[] = []
let pendingBlocks: PendingBlock[] = []
let nextBlock = 0
let inFlightBytes = 0
let ownsExclusiveTraffic = false
let completionTimer: ReturnType<typeof setTimeout> | null = null
let settleTimer: ReturnType<typeof setTimeout> | null = null
let resumeTimer: ReturnType<typeof setTimeout> | null = null
let progressTimer: ReturnType<typeof setTimeout> | null = null
let pumpTimer: ReturnType<typeof setTimeout> | null = null
let acknowledgmentTimer: ReturnType<typeof setTimeout> | null = null
let resumeAttempt: 'requested' | 'confirmed' | null = null
let responseChannelReady = false
let pendingIdleSince = 0
let acknowledgedBlocks = 0
let lastAcknowledgedLine: number | null = null
let programHasMotion = false
let sawBusyState = false
let drainStartedAt = 0
let endWasSynchronized = false
let previousReportInterval: number | null = null
let autoReportChanged = false
let finishing = false
let resettingAfterError = false
let pluginStartCheck: (() => boolean) | undefined
let wakeLock: { release: () => Promise<void> } | null = null
let wakeLockPending = false

function stripComments(raw: string) {
  // Most lines of large generated files carry no comment at all.
  if (raw.indexOf('(') < 0 && raw.indexOf(';') < 0) return raw.trim()
  let result = ''
  let depth = 0
  for (const char of raw) {
    if (char === ';' && depth === 0) break
    if (char === '(') { depth++; continue }
    if (char === ')' && depth > 0) { depth--; continue }
    if (depth === 0) result += char
  }
  return result.trim()
}

function classifyBlock(executable: string): { barrier: StreamBarrier; hasMotion: boolean } {
  const codes = new Set<number>()
  if (/m/i.test(executable)) {
    const mWords = executable.matchAll(/M\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/gi)
    for (const match of mWords) codes.add(Number(match[1]))
  }
  const barrier: StreamBarrier = codes.has(2) || codes.has(30)
    ? 'end'
    : codes.has(0)
      ? 'pause'
      : codes.has(6) ? 'tool-change' : null

  // Axis-only modal moves are motion too. A false positive only adds a short,
  // safe Idle confirmation at EOF; a false negative could complete too early.
  const hasMotion = /G\s*0*[0123](?:\.0*)?(?=[A-Z\s]|$)/i.test(executable)
    || /[XYZABC]\s*[+-]?(?:\d|\.)/i.test(executable)
  return { barrier, hasMotion }
}

/** UTF-8 byte length, without allocating an encoded copy of every line. */
function utf8ByteLength(text: string) {
  let bytes = text.length
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 0x80) continue
    if (code < 0x800) {
      bytes += 1
      continue
    }
    bytes += 2
    // A surrogate pair is two UTF-16 units and four UTF-8 bytes; a lone
    // surrogate is encoded as the three-byte replacement character.
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index++
    }
  }
  return bytes
}

export function buildStreamBlocks(text: string): {
  blocks: StreamBlock[]
  totalSourceLines: number
  ignoredAfterEnd: number
} {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  const streamBlocks: StreamBlock[] = []
  let endSeen = false
  let ignoredAfterEnd = 0

  lines.forEach((raw, index) => {
    const executable = stripComments(raw)
    if (!executable || executable === '%') return
    if (endSeen) {
      ignoredAfterEnd++
      return
    }
    const command = raw.trim()
    const { barrier, hasMotion } = classifyBlock(executable)
    streamBlocks.push({
      command,
      sourceLine: index + 1,
      wireBytes: utf8ByteLength(command) + 1,
      barrier,
      hasMotion,
    })
    if (barrier === 'end') endSeen = true
  })
  return { blocks: streamBlocks, totalSourceLines: Math.max(1, lines.length), ignoredAfterEnd }
}

function clearResumeAttempt() {
  if (resumeTimer) clearTimeout(resumeTimer)
  resumeTimer = null
  resumeAttempt = null
}

function clearTimers() {
  if (completionTimer) clearTimeout(completionTimer)
  if (settleTimer) clearTimeout(settleTimer)
  clearResumeAttempt()
  if (progressTimer) clearTimeout(progressTimer)
  if (pumpTimer) clearTimeout(pumpTimer)
  if (acknowledgmentTimer) clearTimeout(acknowledgmentTimer)
  completionTimer = null
  settleTimer = null
  progressTimer = null
  pumpTimer = null
  acknowledgmentTimer = null
}

function publishProgress() {
  if (progressTimer) clearTimeout(progressTimer)
  progressTimer = null
  useGCodeSenderStore.setState({
    completedBlocks: acknowledgedBlocks,
    acceptedLine: lastAcknowledgedLine,
  })
}

function recordAcknowledgment(block: StreamBlock, publishImmediately = false) {
  acknowledgedBlocks++
  lastAcknowledgedLine = block.sourceLine
  if (publishImmediately) {
    publishProgress()
  } else if (!progressTimer) {
    progressTimer = setTimeout(publishProgress, PROGRESS_PUBLISH_MS)
  }
}

/**
 * Keeps the screen on while a job (local stream or SD run) is tracked, or an
 * untracked stream such as framing runs. Browsers only offer this on secure
 * pages (HTTPS, localhost), not on plain HTTP.
 */
function jobKeepsScreenOn() {
  return !!useGCodeStore.getState().trackedJob
    || isActiveStreamPhase(useGCodeSenderStore.getState().phase)
}

async function acquireWakeLock() {
  if (wakeLock || wakeLockPending || document.visibilityState !== 'visible') return
  const nav = navigator as Navigator & {
    wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> }
  }
  if (!nav.wakeLock) return
  wakeLockPending = true
  try {
    const lock = await nav.wakeLock.request('screen')
    // The job may have ended, or the page been hidden, while the request was pending.
    if (jobKeepsScreenOn() && document.visibilityState === 'visible') wakeLock = lock
    else void lock.release().catch(() => undefined)
  } catch { /* denied */ } finally {
    wakeLockPending = false
  }
}

function releaseWakeLock() {
  const current = wakeLock
  wakeLock = null
  if (current) void current.release().catch(() => undefined)
}

function releaseExclusiveTraffic() {
  if (!ownsExclusiveTraffic) return
  ownsExclusiveTraffic = false
  resumeResponseTraffic()
}

function disconnectedMessage(action = 'streaming') {
  const reason = getLastDisconnectReason()
  const text = action === 'preparing the stream'
    ? __uiText("store.gcodeSender.disconnected.preparing.1", "Controller disconnected while preparing the stream{reason}.")
    : action === 'resuming the stream'
      ? __uiText("store.gcodeSender.disconnected.resuming.1", "Controller disconnected while resuming the stream{reason}.")
      : __uiText("store.gcodeSender.disconnected.streaming.1", "Controller disconnected while streaming{reason}.")
  return formatUi(text, { reason: reason ? `: ${reason}` : '' })
}

interface FinishRequest {
  phase: 'completed' | 'aborted' | 'error'
  error: string | null
  failureLine: number | null
  failureLineSource: 'position' | 'acknowledged' | null
}

function finalizeFinish(request: FinishRequest) {
  pluginStartCheck = undefined
  previousReportInterval = null
  autoReportChanged = false
  releaseExclusiveTraffic()
  finishing = false
  useGCodeSenderStore.setState(request)
}

function finish(phase: 'completed' | 'aborted' | 'error', error: string | null = null) {
  if (finishing) return
  finishing = true
  const trackedLine = phase === 'error' && !pluginStartCheck ? useGCodeStore.getState().activeSourceLine : null
  const failureLine = phase === 'error' ? trackedLine ?? lastAcknowledgedLine : null
  const request: FinishRequest = {
    phase,
    error,
    failureLine,
    failureLineSource: trackedLine != null
      ? 'position'
      : failureLine != null ? 'acknowledged' : null,
  }
  publishProgress()
  clearTimers()
  pendingBlocks = []
  inFlightBytes = 0
  responseChannelReady = false
  pendingIdleSince = 0

  if (!autoReportChanged || previousReportInterval == null || !isSocketOpen()) {
    finalizeFinish(request)
    return
  }

  // After reset/error, allow stale program responses to drain before issuing
  // the restoration command. Normal completion already has an empty FIFO.
  const restoreDelay = phase === 'completed' ? 0 : 500
  settleTimer = setTimeout(() => {
    settleTimer = null
    void sendExclusiveResponseCommand(`$RI=${previousReportInterval}`, 2000)
      .finally(() => finalizeFinish(request))
  }, restoreDelay)
}

function enterDraining(synchronizedEnd = false) {
  if (useGCodeSenderStore.getState().phase === 'draining') return
  drainStartedAt = Date.now()
  endWasSynchronized = synchronizedEnd
  useGCodeSenderStore.setState({ phase: 'draining' })
  scheduleDrainCheck()
}

function scheduleDrainCheck() {
  if (completionTimer) clearTimeout(completionTimer)
  completionTimer = setTimeout(() => {
    const sender = useGCodeSenderStore.getState()
    if (sender.phase !== 'draining') return
    const machineState = useMachineStore.getState().status.state
    const elapsed = Date.now() - drainStartedAt
    if (machineState === 'Idle' && (
      sawBusyState
      || endWasSynchronized
      || !programHasMotion
      || elapsed >= DRAIN_IDLE_GRACE_MS
    )) {
      finish('completed')
      return
    }
    scheduleDrainCheck()
  }, 200)
}

function schedulePump(delay = TRANSPORT_RETRY_MS) {
  if (pumpTimer) return
  pumpTimer = setTimeout(() => {
    pumpTimer = null
    pump()
  }, delay)
}

function scheduleAcknowledgmentCheck() {
  if (acknowledgmentTimer) clearTimeout(acknowledgmentTimer)
  acknowledgmentTimer = null
  if (pendingBlocks.length === 0) return
  acknowledgmentTimer = setTimeout(() => {
    acknowledgmentTimer = null
    const sender = useGCodeSenderStore.getState()
    if (!ownsExclusiveTraffic || !isActiveStreamPhase(sender.phase)) return
    if (!isSocketOpen()) {
      finish('error', disconnectedMessage())
      return
    }

    // A Run/Hold/Door block can legitimately wait a long time for planner
    // space. Idle with an outstanding block cannot: the controller has
    // finished everything it accepted, so its terminal response was lost.
    const machineState = useMachineStore.getState().status.state
    if (machineState !== 'Idle') {
      pendingIdleSince = 0
    } else if (pendingIdleSince === 0) {
      pendingIdleSince = Date.now()
    } else if (Date.now() - pendingIdleSince >= LOST_ACK_IDLE_GRACE_MS) {
      const oldest = pendingBlocks[0]
      finish('error', formatUi(__uiText("store.gcodeSender.coverage.1", "File line {v0}: controller stopped acknowledging the stream while the WebSocket remained open."), { v0: oldest.block.sourceLine }))
      return
    }
    scheduleAcknowledgmentCheck()
  }, 500)
}

async function configureStreamAutoReporting() {
  const query = await sendExclusiveResponseCommand('$RI')
  if (!ownsExclusiveTraffic || finishing || useGCodeSenderStore.getState().phase !== 'streaming') return

  if (query.outcome !== 'ok' && query.outcome !== 'error') {
    finish('error', __uiText("store.gcodeSender.coverage.2", "Could not establish exclusive controller reporting for the G-code stream."))
    return
  }

  if (query.outcome === 'ok') {
    const joined = query.lines.join('\n')
    const intervalMatch = joined.match(/auto report interval is\s+(\d+)\s*ms/i)
    const wasOff = /auto reporting is off/i.test(joined)
    previousReportInterval = intervalMatch ? Number(intervalMatch[1]) : wasOff ? 0 : null

    if (previousReportInterval != null && previousReportInterval > 0) {
      // Once sent, a missing response is ambiguous: FluidNC may have applied
      // the change. Mark it for restoration until an explicit error proves it
      // was rejected.
      autoReportChanged = true
      const disabled = await sendExclusiveResponseCommand('$RI=0')
      if (!ownsExclusiveTraffic || finishing || useGCodeSenderStore.getState().phase !== 'streaming') return
      if (disabled.outcome === 'error') {
        autoReportChanged = false
      } else if (disabled.outcome !== 'ok') {
        finish('error', __uiText("store.gcodeSender.coverage.3", "Controller stopped responding while automatic status reports were being suspended."))
        return
      }
    }
  }

  if (pluginStartCheck && !pluginStartCheck()) {
    finish('error', 'The machine moved or became unavailable while preparing the stream. Plan again from its current position.')
    return
  }
  responseChannelReady = true
  pump()
}

function waitForExclusiveResponseChannel(startedAt: number) {
  if (!ownsExclusiveTraffic || useGCodeSenderStore.getState().phase !== 'streaming') return
  if (!isSocketOpen()) {
    finish('error', disconnectedMessage('preparing the stream'))
    return
  }
  if (isResponseTrafficQuiescent() && useMachineStore.getState().status.state === 'Idle') {
    void configureStreamAutoReporting()
    return
  }
  if (Date.now() - startedAt >= STREAM_PREPARE_TIMEOUT_MS) {
    finish('error', __uiText("store.gcodeSender.coverage.4", "Could not start the stream because an earlier controller command did not finish."))
    return
  }
  settleTimer = setTimeout(() => {
    settleTimer = null
    waitForExclusiveResponseChannel(startedAt)
  }, 25)
}

function confirmResume() {
  clearResumeAttempt()
  if (pendingBlocks[0]?.block.barrier === 'pause') {
    // FluidNC can leave the pause before acknowledging M0. Keep the barrier
    // in place until its acknowledgement arrives.
    resumeAttempt = 'confirmed'
    return
  }
  if (nextBlock >= blocks.length && pendingBlocks.length === 0) enterDraining(endWasSynchronized)
  else {
    useGCodeSenderStore.setState({ phase: 'streaming' })
    pump()
  }
}

function pump() {
  const state = useGCodeSenderStore.getState()
  if (state.phase !== 'streaming') return
  if (!responseChannelReady || useMachineStore.getState().parkPendingUntil !== null) return
  if (!isSocketOpen()) {
    finish('error', disconnectedMessage())
    return
  }
  if (!isStreamTransportWritable()) {
    schedulePump()
    return
  }

  while (nextBlock < blocks.length) {
    const block = blocks[nextBlock]
    const pendingBarrier = pendingBlocks.some(item => item.block.barrier !== null)
    if (pendingBarrier) return
    if (pendingBlocks.length >= STREAM_WINDOW_BLOCKS) return
    // Stop/tool/end commands must execute alone, after all earlier blocks have
    // acknowledged, so FluidNC cannot read past a program-control boundary.
    if (block.barrier && pendingBlocks.length > 0) return
    if (pendingBlocks.length > 0 && inFlightBytes + block.wireBytes > STREAM_WINDOW_BYTES) return

    if (!sendStreamRaw(block.command)) {
      finish('error', disconnectedMessage())
      return
    }
    pendingBlocks.push({ block })
    pendingIdleSince = 0
    inFlightBytes += block.wireBytes
    scheduleAcknowledgmentCheck()
    nextBlock++
    if (block.barrier) return
  }

  if (pendingBlocks.length === 0) enterDraining()
}

export const useGCodeSenderStore = create<SenderState>((set, get) => ({
  phase: 'idle',
  fileName: null,
  showRuntimeEstimate: true,
  jobId: 0,
  acceptedLine: null,
  failureLine: null,
  failureLineSource: null,
  totalSourceLines: 0,
  completedBlocks: 0,
  totalBlocks: 0,
  notice: null,
  error: null,

  start: (text, fileName, options) => {
    const machine = useMachineStore.getState()
    if (!isSocketOpen() || !machine.connected || machine.status.state !== 'Idle' || isResponseTrafficSuspended()) return false
    if (isActiveStreamPhase(get().phase)) return false

    const built = buildStreamBlocks(text)
    if (built.blocks.length === 0) {
      set({ phase: 'error', fileName, notice: null, error: __uiText("store.gcodeSender.coverage.5", "This file contains no executable G-code.") })
      return false
    }
    const oversized = built.blocks.find(block => block.wireBytes - 1 > MAX_COMMAND_BYTES)
    if (oversized) {
      set({
        phase: 'error',
        fileName,
        notice: null,
        error: formatUi(__uiText("store.gcodeSender.oversized.1", "File line {line} exceeds the supported {bytes}-byte controller line length."), { line: oversized.sourceLine, bytes: MAX_COMMAND_BYTES }),
      })
      return false
    }

    if (!trySuspendResponseTraffic()) return false

    blocks = built.blocks
    pendingBlocks = []
    nextBlock = 0
    inFlightBytes = 0
    responseChannelReady = false
    pendingIdleSince = 0
    acknowledgedBlocks = 0
    lastAcknowledgedLine = null
    programHasMotion = blocks.some(block => block.hasMotion)
    sawBusyState = false
    drainStartedAt = 0
    endWasSynchronized = false
    previousReportInterval = null
    autoReportChanged = false
    finishing = false
    pluginStartCheck = options?.pluginStartCheck
    clearTimers()
    ownsExclusiveTraffic = true
    set({
      phase: 'streaming',
      fileName,
      showRuntimeEstimate: !pluginStartCheck && options?.showRuntimeEstimate !== false,
      jobId: get().jobId + 1,
      acceptedLine: null,
      failureLine: null,
      failureLineSource: null,
      totalSourceLines: built.totalSourceLines,
      completedBlocks: 0,
      totalBlocks: built.blocks.length,
      notice: built.ignoredAfterEnd > 0
        ? __uiPlural("store.gcodeSender.ignored", built.ignoredAfterEnd, { one: "{count} executable line after M2/M30 will not be sent.", other: "{count} executable lines after M2/M30 will not be sent." })
        : null,
      error: null,
    })
    // Stop new response-producing UI traffic, then wait until anything already
    // queued or on the wire has settled before claiming the FIFO response lane.
    const preparingSince = Date.now()
    settleTimer = setTimeout(() => {
      settleTimer = null
      waitForExclusiveResponseChannel(preparingSince)
    }, 25)
    return true
  },

  pause: () => {
    if (get().phase !== 'streaming' && get().phase !== 'draining') return
    // No program block has been sent while the response channel is preparing,
    // so entering Paused here would strand the preparation handshake.
    if (get().phase === 'streaming' && !responseChannelReady) return
    sendRealtimeNow(0x21)
    set({ phase: 'paused' })
  },

  park: () => {
    if (!responseChannelReady || !isActiveStreamPhase(get().phase) || resumeAttempt) return
    requestPark()
  },

  resume: () => {
    if (get().phase !== 'paused' || resumeAttempt) return false
    const { status, parkPendingUntil } = useMachineStore.getState()
    if (parkPendingUntil !== null || status.holdComplete === false || isDoorBlocked(status)) return false
    if (!sendRealtimeNow(0x7e)) {
      finish('error', disconnectedMessage('resuming the stream'))
      return false
    }
    resumeAttempt = 'requested'
    // Door restoration completes via a status transition. The timeout covers
    // ordinary holds where an empty planner may settle at Idle without Run.
    if (status.state !== 'Door') {
      resumeTimer = setTimeout(() => {
        resumeTimer = null
        const state = useMachineStore.getState().status.state
        if (state === 'Idle') confirmResume()
        else if (state !== 'Door') clearResumeAttempt()
      }, 500)
    }
    return true
  },

  abort: () => {
    if (!isActiveStreamPhase(get().phase)) return
    sendRealtimeNow(0x18)
    finish('aborted')
  },

  dismiss: () => {
    if (isActiveStreamPhase(get().phase)) return
    set({ phase: 'idle', fileName: null, acceptedLine: null, failureLine: null, failureLineSource: null, notice: null, error: null })
  },
}))

onLine(line => {
  if (!ownsExclusiveTraffic || pendingBlocks.length === 0) return
  if (line === 'ok') {
    const acknowledged = pendingBlocks.shift()!.block
    pendingIdleSince = 0
    inFlightBytes = Math.max(0, inFlightBytes - acknowledged.wireBytes)
    scheduleAcknowledgmentCheck()
    recordAcknowledgment(acknowledged, acknowledged.barrier !== null || nextBlock >= blocks.length)

    if (acknowledged.barrier === 'pause') {
      if (resumeAttempt === 'confirmed') confirmResume()
      else useGCodeSenderStore.setState({ phase: 'paused' })
      return
    }
    if (acknowledged.barrier === 'end') {
      nextBlock = blocks.length
      enterDraining(true)
      return
    }
    if (acknowledged.barrier === 'tool-change') {
      settleTimer = setTimeout(() => {
        pump()
      }, TOOL_CHANGE_SETTLE_MS)
      return
    }
    pump()
  } else if (line === 'error' || line.startsWith('error:') || line.startsWith('ALARM:') || line.includes('[MSG:ERR')) {
    const sourceLine = pendingBlocks[0]?.block.sourceLine
    // The reset re-enters through onSoftReset; keep it from finishing the job
    // as a plain abort before the error below is recorded.
    resettingAfterError = true
    sendRealtimeNow(0x18)
    resettingAfterError = false
    finish('error', `${sourceLine ? formatUi(__uiText("store.gcodeSender.file_line_prefix.1", "File line {line}: "), { line: sourceLine }) : ''}${line}`)
  }
})

onSoftReset(() => {
  if (ownsExclusiveTraffic && !resettingAfterError) finish('aborted')
})

onSessionTaken(() => {
  if (!ownsExclusiveTraffic) return
  sendRealtimeNow(0x21)
  finish('error', __uiText("store.gcodeSender.coverage.6", "Another FigUI page took control. The local stream was feed-held for safety."))
})

useMachineStore.subscribe((state, previous) => {
  const sender = useGCodeSenderStore.getState()
  if (!isActiveStreamPhase(sender.phase)) return
  if (previous.connected && !state.connected) {
    finish('error', disconnectedMessage())
    return
  }
  const { status } = state
  if (status.state === 'Alarm') {
    finish('error', formatUi(__uiText("store.gcodeSender.controller_alarm.1", "Controller alarm{code}."), { code: status.alarmCode ? ` ${status.alarmCode}` : '' }))
    return
  }
  if (status.state !== 'Idle') sawBusyState = true
  if (responseChannelReady && (status.state === 'Hold' || status.state === 'Door') && sender.phase !== 'paused') {
    useGCodeSenderStore.setState({ phase: 'paused' })
  } else if (sender.phase === 'paused') {
    if ((status.state === 'Run' && previous.status.state !== 'Run')
      || (resumeAttempt === 'requested' && previous.status.state === 'Door' && status.state === 'Idle')) {
      confirmResume()
    } else if ((resumeAttempt === 'confirmed' && status.state !== 'Run' && status.state !== 'Idle')
      || (status.state === 'Hold' && previous.status.state !== 'Hold')
      || (status.state === 'Door' && (status.doorPhase === 'open' || status.doorPhase === 'parking'
        || becameDoorReady(status, previous.status)))) {
      clearResumeAttempt()
    }
  } else if (!state.controllerResetPending && previous.parkPendingUntil !== null && state.parkPendingUntil === null) {
    pump()
  }
})

window.addEventListener('beforeunload', event => {
  const phase = useGCodeSenderStore.getState().phase
  if (!isActiveStreamPhase(phase)) return
  event.preventDefault()
  event.returnValue = ''
})

window.addEventListener('pagehide', () => {
  const phase = useGCodeSenderStore.getState().phase
  if (isActiveStreamPhase(phase)) sendRealtimeNow(0x21)
})

function syncWakeLock() {
  if (jobKeepsScreenOn()) void acquireWakeLock()
  else releaseWakeLock()
}
useGCodeStore.subscribe(syncWakeLock)
useGCodeSenderStore.subscribe(syncWakeLock)

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') releaseWakeLock()
  else syncWakeLock()
})
