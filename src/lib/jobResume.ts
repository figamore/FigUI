import { useMachineStore } from '../store'
import { useSingleBlockStore } from '../store/singleBlock'
import { useGCodeSenderStore } from '../store/gcodeSender'
import { isDoorBlocked } from './door'

export function useJobResume() {
  const status = useMachineStore(s => s.status)
  const connected = useMachineStore(s => s.connected)
  const resetPending = useMachineStore(s => s.controllerResetPending)
  const parkPending = useMachineStore(s => s.parkPendingUntil !== null)
  const block = useSingleBlockStore()
  const senderPhase = useGCodeSenderStore(s => s.phase)
  const senderActive = ['streaming', 'paused', 'draining'].includes(senderPhase)
  const doorBlocked = isDoorBlocked(status)
  const stepHold = status.state === 'Hold' && status.pinState.includes('Q') && (!!block.pendingBlock || block.advancing) && !senderActive
  const disabled = !connected || resetPending || parkPending || status.holdComplete === false || doorBlocked
    || (status.state !== 'Hold' && status.state !== 'Door')
    || (senderActive ? senderPhase !== 'paused'
      : block.requestedMode !== null || block.advancing || (status.state === 'Hold' && !!block.pendingBlock && !block.ready))

  return { disabled, stepHold, doorBlocked, resume: resumeHeldJob }
}

export function resumeHeldJob(): boolean {
  const { status, connected, controllerResetPending, parkPendingUntil } = useMachineStore.getState()
  if (!connected || controllerResetPending || parkPendingUntil !== null || status.holdComplete === false
    || (status.state !== 'Hold' && status.state !== 'Door')
    || isDoorBlocked(status)) return false
  const sender = useGCodeSenderStore.getState()
  if (['streaming', 'paused', 'draining'].includes(sender.phase)) {
    if (sender.phase !== 'paused') return false
    return sender.resume()
  } else {
    const block = useSingleBlockStore.getState()
    if (block.requestedMode !== null || block.advancing || (status.state === 'Hold' && block.pendingBlock && !block.ready)) return false
    block.resume()
  }
  return true
}
