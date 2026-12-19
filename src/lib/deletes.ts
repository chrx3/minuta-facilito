import { useSyncExternalStore } from 'react'
import { list, remove } from 'aws-amplify/storage'
import { client, type Meeting } from './client'
import { dismissInterruptedMeeting } from './recording'

// A meeting stuck in PROCESSING longer than this can be deleted: the pipeline (3 hours at most) gave up on it.
const STUCK_PROCESSING_MS = 201 * 60_000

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

/** Deletes a task with its activity history. */
async function deleteTask(taskId: string) {
  let nextToken: string | null | undefined
  do {
    const page = await client.models.Activity.list({ filter: { taskId: { eq: taskId } }, nextToken, limit: 1000 })
    failIf(page.errors)
    for (const activity of page.data) failIf((await client.models.Activity.delete({ id: activity.id })).errors)
    nextToken = page.nextToken
  } while (nextToken)
  failIf((await client.models.Task.delete({ id: taskId })).errors)
}

// ---------- Delete with undo ----------
// The meeting row or task card leaves the screen at once; the real delete runs after UNDO_MS unless the user undoes it.
// Kept outside the screens so it finishes even if the user moves to another page meanwhile.

const UNDO_MS = 6000
const FAILED_NOTICE_MS = 8000

export type DeleteKind = 'meeting' | 'task'
export type PendingDelete = { id: string; kind: DeleteKind; title: string; phase: 'waiting' | 'deleting' | 'failed' }

let pending: PendingDelete[] = []
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const listeners = new Set<() => void>()

// Deletes the user confirmed survive a reload or a closed tab: the app finishes them the next time it opens.
const SAVED_KEY = 'minuta.pendingDeletes'

function setPending(next: PendingDelete[]) {
  pending = next
  try {
    const saved = pending.filter((item) => item.phase !== 'failed').map(({ id, kind, title }) => ({ id, kind, title }))
    if (saved.length) localStorage.setItem(SAVED_KEY, JSON.stringify(saved))
    else localStorage.removeItem(SAVED_KEY)
  } catch {
    // Storage blocked (private mode): deletes still work while the page stays open.
  }
  listeners.forEach((listener) => listener())
}

/** On sign-out: another account on this browser must not try (or see) these deletes. */
export function forgetPendingDeletes() {
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
  setPending([])
}

/** Finishes the deletes a previous visit left halfway. Call once the user is signed in. */
export function resumePendingDeletes() {
  let saved: { id: string; kind?: DeleteKind; title: string }[] = []
  try {
    saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? '[]')
  } catch {
    return
  }
  const fresh = saved.filter((item) => item?.id && !pending.some((entry) => entry.id === item.id))
  if (!fresh.length) return
  setPending([
    ...pending,
    ...fresh.map((item) => ({ id: item.id, kind: item.kind === 'task' ? 'task' as const : 'meeting' as const, title: item.title ?? '', phase: 'deleting' as const })),
  ])
  fresh.forEach((item) => void runDelete(item.id))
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

/** Ids hidden from the screen: waiting for the undo window or being deleted. A failed delete shows the item again. */
export function hiddenIds(items: PendingDelete[], kind: DeleteKind) {
  return new Set(items.filter((item) => item.kind === kind && item.phase !== 'failed').map((item) => item.id))
}

export function scheduleDelete(item: { id: string; kind: DeleteKind; title: string }) {
  if (pending.some((entry) => entry.id === item.id)) forget(item.id)
  setPending([...pending, { id: item.id, kind: item.kind, title: item.title, phase: 'waiting' }])
  timers.set(item.id, setTimeout(() => void runDelete(item.id), UNDO_MS))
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
  const item = pending.find((entry) => entry.id === id)
  if (!item) return
  patch(id, 'deleting')
  try {
    await (item.kind === 'task' ? deleteTask(id) : deleteMeeting(id))
    forget(id)
  } catch (error) {
    console.error('Meeting delete failed', error)
    patch(id, 'failed')
    timers.set(id, setTimeout(() => forget(id), FAILED_NOTICE_MS))
  }
}
