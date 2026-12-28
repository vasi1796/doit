import { db } from './database'
import { mergeRemoteEvents } from './merge-events'
import { redirectToLogin } from '../api/http'

const BASE_INTERVAL = 30_000     // 30 seconds
const MAX_INTERVAL = 300_000     // 5 minutes
const JITTER_RANGE = 5_000       // ±5 seconds
const MAX_RETRIES = 5            // server rejections before an op is discarded

// WebSocket reconnection
const WS_BASE_DELAY = 1_000     // 1 second
const WS_MAX_DELAY = 30_000     // 30 seconds

/**
 * SyncEngine handles push (queue flush) and pull (remote event merge).
 * Uses HTTP polling as the reliable baseline and WebSocket for near-instant updates.
 */
export class SyncEngine {
  private timerId: ReturnType<typeof setTimeout> | null = null
  private interval = BASE_INTERVAL
  private syncing = false
  private pendingSync = false
  private halted = false
  private currentRun: Promise<void> | null = null

  // WebSocket
  private ws: WebSocket | null = null
  private wsDelay = WS_BASE_DELAY
  private wsTimerId: ReturnType<typeof setTimeout> | null = null
  private stopped = false

  private notify: ((message: string) => void) | null = null
  private mergeFailureNotified = false

  /** User-facing feedback channel (a toast) — wired in by AppLayout. */
  setNotifier(fn: ((message: string) => void) | null): void {
    this.notify = fn
  }

  start(): void {
    this.stopped = false
    document.addEventListener('visibilitychange', this.handleVisibility)
    this.connectWS()
    // Catch up as soon as the local seed is ready.
    void this.sync().finally(() => this.scheduleNext())
  }

  stop(): void {
    this.stopped = true
    document.removeEventListener('visibilitychange', this.handleVisibility)
    if (this.timerId !== null) {
      clearTimeout(this.timerId)
      this.timerId = null
    }
    if (this.wsTimerId !== null) {
      clearTimeout(this.wsTimerId)
      this.wsTimerId = null
    }
    if (this.nudgeTimer !== null) {
      clearTimeout(this.nudgeTimer)
      this.nudgeTimer = null
    }
    if (this.ws) {
      this.ws.close()
      this.ws = null
    }
  }

  sync(): Promise<void> {
    if (this.halted) return Promise.resolve()
    if (this.syncing) {
      // A sync is in flight — remember the request and run one trailing sync
      // when it finishes, so pings arriving mid-sync are never lost. Return
      // the in-flight run so callers awaiting a flush await real work.
      this.pendingSync = true
      return this.currentRun ?? Promise.resolve()
    }
    this.currentRun = this.runSync()
    return this.currentRun
  }

  /** Await any in-flight run, then flush once more — used at sign-out so
   * queued ops actually reach the server before the wipe. */
  async drain(): Promise<void> {
    if (this.currentRun) await this.currentRun.catch(() => {})
    await this.sync()
  }

  /** Permanently stop and forbid further database writes — called before the
   * sign-out wipe so an in-flight response cannot recreate the deleted DB. */
  halt(): void {
    this.halted = true
    this.stop()
  }

  private async runSync(): Promise<void> {
    this.syncing = true
    window.dispatchEvent(new Event('sync:start'))

    try {
      const ops = await db.syncQueue.orderBy('createdAt').toArray()
      const cursor = await db.syncState.get('cursor')

      const body = {
        operations: ops.map((op) => ({
          type: op.operationType,
          aggregate_id: op.aggregateId,
          data: JSON.parse(op.data),
          hlc_time: op.hlcTime,
          hlc_counter: op.hlcCounter,
        })),
        // First pull after seeding or upgrading also repairs missed creates.
        cursor: cursor?.eventCursor
          ? { hlc_time: cursor.hlcTime, hlc_counter: cursor.hlcCounter }
          : { hlc_time: 0, hlc_counter: 0 },
      }

      const res = await fetch('/api/v1/sync', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (this.halted) {
        // Halted mid-flight (sign-out): any database write past this point
        // would recreate the wiped database via Dexie's auto-open.
        return
      }

      if (res.status === 401) {
        // Session expired: stop flushing under a dead session. Local data and
        // the queue survive — the boot owner check decides whether they are
        // kept (same user re-login) or wiped (different account).
        this.halt()
        redirectToLogin()
        return
      }

      if (!res.ok) {
        const body = await res.text().catch(() => '(unreadable)')
        console.warn(`sync: HTTP ${res.status} — ${body}`)
        this.increaseBackoff()
        return
      }

      const result = await res.json()
      if (this.halted) return

      const failedIndices = new Set<number>(result.failed_ops ?? [])

      const successOpIds: number[] = []
      const failedOps: { id: number; index: number }[] = []

      for (let i = 0; i < ops.length; i++) {
        const opId = ops[i].id
        if (!opId) continue
        if (failedIndices.has(i)) {
          failedOps.push({ id: opId, index: i })
        } else {
          successOpIds.push(opId)
        }
      }

      await db.syncQueue.bulkDelete(successOpIds)

      if (failedOps.length > 0) {
        console.warn(`sync: ${failedOps.length} operation(s) failed, will retry`)
        const expiredIds: number[] = []
        for (const { id } of failedOps) {
          const op = await db.syncQueue.get(id)
          if (!op) continue
          const newRetryCount = (op.retryCount ?? 0) + 1
          if (newRetryCount > MAX_RETRIES) {
            console.error(`sync: operation ${id} (${op.operationType} on ${op.aggregateId}) exceeded ${MAX_RETRIES} retries, discarding`)
            expiredIds.push(id)
          } else {
            await db.syncQueue.update(id, { retryCount: newRetryCount })
          }
        }
        if (expiredIds.length > 0) {
          await db.syncQueue.bulkDelete(expiredIds)
          this.notify?.(
            expiredIds.length === 1
              ? 'An offline change could not be synced and was discarded'
              : `${expiredIds.length} offline changes could not be synced and were discarded`,
          )
        }
      }

      // An empty pull (including a server-side read failure) cannot
      // confirm that a legacy cursor has been repaired.
      if (!result.events?.length || this.halted) {
        this.resetBackoff()
        return
      }

      if (!await mergeRemoteEvents(result.events, cursor)) {
        // Retry the whole batch from the same cursor on the next pull.
        if (!this.mergeFailureNotified) {
          this.mergeFailureNotified = true
          this.notify?.('Some changes from another device could not be applied — retrying')
        }
        this.increaseBackoff()
        return
      }
      this.mergeFailureNotified = false

      if (result.cursor && !this.halted) {
        await db.syncState.put({
          key: 'cursor',
          eventCursor: true,
          hlcTime: result.cursor.hlc_time,
          hlcCounter: result.cursor.hlc_counter,
        })
      }

      this.resetBackoff()
    } catch (err) {
      console.warn('sync: poll failed', err)
      this.increaseBackoff()
    } finally {
      this.syncing = false
      window.dispatchEvent(new Event('sync:end'))
      if (this.pendingSync) {
        this.pendingSync = false
        if (!this.stopped && !this.halted) void this.sync()
      }
    }
  }

  /** Trigger a sync soon after a local write. Debounces rapid writes. */
  nudge(): void {
    if (this.nudgeTimer) return
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null
      this.sync()
    }, 500) // 500ms debounce — batches rapid writes
  }

  private nudgeTimer: ReturnType<typeof setTimeout> | null = null

  // --- WebSocket ---

  private connectWS(): void {
    if (this.stopped) return

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${protocol}//${location.host}/api/v1/ws`

    try {
      this.ws = new WebSocket(url)
    } catch (err) {
      console.warn('sync: WebSocket connect failed', err)
      this.scheduleWSReconnect()
      return
    }

    this.ws.onmessage = (event) => {
      try {
        // The server sends thin {"type":"sync"} pings — no event payloads.
        // State transfer happens exclusively through the /sync pull.
        const msg = JSON.parse(event.data)
        if (msg && msg.type === 'sync') {
          void this.sync()
        }
      } catch (err) {
        console.warn('sync: WebSocket message parse failed', err)
      }
    }

    this.ws.onopen = () => {
      this.wsDelay = WS_BASE_DELAY
    }

    this.ws.onclose = () => {
      this.ws = null
      if (!this.stopped) {
        this.scheduleWSReconnect()
      }
    }

    this.ws.onerror = () => {}  // onclose handles reconnect
  }

  private scheduleWSReconnect(): void {
    if (this.stopped) return
    const jitter = Math.round(Math.random() * 1000)
    this.wsTimerId = setTimeout(() => {
      this.connectWS()
      // On reconnect, trigger full sync to catch missed events
      this.sync()
    }, this.wsDelay + jitter)
    this.wsDelay = Math.min(this.wsDelay * 2, WS_MAX_DELAY)
  }

  // --- Polling ---

  private handleVisibility = (): void => {
    if (document.visibilityState === 'visible') {
      this.sync()
    }
  }

  private scheduleNext(): void {
    if (this.stopped) return
    const jitter = Math.round((Math.random() - 0.5) * 2 * JITTER_RANGE)
    this.timerId = setTimeout(() => {
      this.sync().finally(() => this.scheduleNext())
    }, this.interval + jitter)
  }

  private resetBackoff(): void {
    this.interval = BASE_INTERVAL
  }

  private increaseBackoff(): void {
    this.interval = Math.min(this.interval * 2, MAX_INTERVAL)
  }
}
