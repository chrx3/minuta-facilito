import { fetchAuthSession } from 'aws-amplify/auth'

type Observer<T> = { next: (value: T) => void; error?: (error: unknown) => void }
// Matches RxJS's last subscribe overload, the one TypeScript infers T from (observeQuery returns an RxJS Observable).
type Subscribable<T> = {
  subscribe: (next?: ((value: T) => void) | null, error?: ((error: unknown) => void) | null) => { unsubscribe: () => void }
}

const SESSION_RETRY_MS = [1000, 3000]
// Long enough for a slow first page; a live query that never answers is started over after this.
const FIRST_PAGE_TIMEOUT_MS = 15_000
const MAX_RESTARTS = 2

async function sessionReady() {
  for (let attempt = 0; ; attempt++) {
    try {
      if ((await fetchAuthSession()).tokens?.accessToken) return
    } catch (error) {
      if (attempt >= SESSION_RETRY_MS.length) throw error
    }
    if (attempt >= SESSION_RETRY_MS.length) throw new Error('No hay una sesión activa')
    await new Promise((resolve) => setTimeout(resolve, SESSION_RETRY_MS[attempt]))
  }
}

/**
 * Subscribes to an Amplify observeQuery so that it cannot fail silently. observeQuery fetches its first page in
 * a promise nobody awaits: if getting the session throws at that moment (a token refresh that fails on a flaky
 * network), the error is lost and the list stays empty forever, with no error either. So the session is made
 * ready first, and a query that sends no first page in time is started again, then reported as an error.
 */
export function subscribeSafely<T>(start: () => Subscribable<T>, observer: Observer<T>) {
  let closed = false
  let current: { unsubscribe: () => void } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  async function run(restarts: number) {
    try {
      await sessionReady()
    } catch (error) {
      if (!closed) observer.error?.(error)
      return
    }
    if (closed) return
    let answered = false
    current = start().subscribe(
      (value) => {
        answered = true
        clearTimeout(timer)
        observer.next(value)
      },
      (error) => observer.error?.(error),
    )
    timer = setTimeout(() => {
      if (answered || closed) return
      current?.unsubscribe()
      if (restarts < MAX_RESTARTS) void run(restarts + 1)
      else observer.error?.(new Error('La consulta no respondió'))
    }, FIRST_PAGE_TIMEOUT_MS)
  }

  void run(0)
  return {
    unsubscribe() {
      closed = true
      clearTimeout(timer)
      current?.unsubscribe()
    },
  }
}
