import { useSyncExternalStore } from 'react'
import { list, remove } from 'aws-amplify/storage'
import { client, type Meeting } from './client'
import { dismissInterruptedMeeting } from './recording'

// A meeting stuck in PROCESSING longer than this can be deleted: the pipeline gave up on it.
const STUCK_PROCESSING_MS = 30 * 60_000

/** Why a meeting cannot be deleted right now, or null when it can. */
export function deleteBlocker(meeting: Pick<Meeting, 'id' | 'status' | 'updatedAt'>, recordingMeetingId: string | null): string | null {
  if (recordingMeetingId === meeting.id) return 'Termina la grabación antes de eliminarla.'
  if (meeting.status === 'PROCESSING' && Date.now() - new Date(meeting.updatedAt).getTime() < STUCK_PROCESSING_MS) {
    return 'Espera a que termine de generarse la minuta.'
  }
  return null
}

function failIf(errors?: { message: string }[]) {
  if (errors?.length) throw new Error(errors[0].message)
}

/**
 * Deletes a meeting with its transcript, its pending proposals and its audio.
 * Tasks the user already accepted stay on the board. The meeting goes last, so a failure leaves it listed to try again.
 */
async function deleteMeeting(meetingId: string) {
  let nextToken: string | null | undefined
  do {
    const page = await client.models.TranscriptSegment.listTranscriptSegmentByMeetingIdAndStartMs({ meetingId }, { nextToken })
    failIf(page.errors)
    for (const segment of page.data) failIf((await client.models.TranscriptSegment.delete({ id: segment.id })).errors)
    nextToken = page.nextToken
  } while (nextToken)

  const meeting = await client.models.Meeting.get({ id: meetingId })
  failIf(meeting.errors)
  if (!meeting.data) return
  nextToken = undefined
  do {
    const page = await meeting.data.tasks({ nextToken })
    failIf(page.errors)
    for (const task of page.data) {
      if (task.status === 'PROPOSED') failIf((await client.models.Task.delete({ id: task.id })).errors)
    }
    nextToken = page.nextToken
  } while (nextToken)

  try {
    const audio = await list({ path: ({ identityId }) => `meetings/${identityId}/${meetingId}/`, options: { listAll: true } })
    await Promise.all(audio.items.map((item) => remove({ path: item.path })))
  } catch (error) {
    // The bucket expires meeting audio after 7 days anyway.
    console.warn('Meeting audio not removed', error)
  }

  failIf((await client.models.Meeting.delete({ id: meetingId })).errors)
  dismissInterruptedMeeting(meetingId)
}

// ---------- Delete with undo ----------
// The row leaves the list at once; the real delete runs after UNDO_MS unless the user undoes it.
// Kept outside the screens so it finishes even if the user moves to another page meanwhile.

const UNDO_MS = 6000
const FAILED_NOTICE_MS = 8000

export type PendingDelete = { id: string; title: string; phase: 'waiting' | 'deleting' | 'failed' }

let pending: PendingDelete[] = []
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

function setPending(next: PendingDelete[]) {
  pending = next
  listeners.forEach((listener) => listener())
}

function patch(id: string, phase: PendingDelete['phase']) {
  setPending(pending.map((item) => (item.id === id ? { ...item, phase } : item)))
}

function forget(id: string) {
  clearTimeout(timers.get(id))
  timers.delete(id)
  setPending(pending.filter((item) => item.id !== id))
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePendingDeletes() {
  return useSyncExternalStore(subscribe, () => pending)
}

/** Ids hidden from lists: waiting for the undo window or being deleted. A failed delete shows the meeting again. */
export function hiddenMeetingIds(items: PendingDelete[]) {
  return new Set(items.filter((item) => item.phase !== 'failed').map((item) => item.id))
}

export function scheduleDelete(meeting: Pick<Meeting, 'id' | 'title'>) {
  if (pending.some((item) => item.id === meeting.id)) forget(meeting.id)
  setPending([...pending, { id: meeting.id, title: meeting.title, phase: 'waiting' }])
  timers.set(meeting.id, setTimeout(() => void runDelete(meeting.id), UNDO_MS))
}

export function undoDelete(id: string) {
  const item = pending.find((entry) => entry.id === id)
  if (item?.phase === 'waiting') forget(id)
}

export function dismissDeleteNotice(id: string) {
  const item = pending.find((entry) => entry.id === id)
  if (item?.phase === 'failed') forget(id)
}

async function runDelete(id: string) {
  timers.delete(id)
  patch(id, 'deleting')
  try {
    await deleteMeeting(id)
    forget(id)
  } catch (error) {
    console.error('Meeting delete failed', error)
    patch(id, 'failed')
    timers.set(id, setTimeout(() => forget(id), FAILED_NOTICE_MS))
  }
}
