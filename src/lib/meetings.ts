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
export async function deleteMeeting(meetingId: string) {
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
