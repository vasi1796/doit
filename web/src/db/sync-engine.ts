import { uuid } from './uuid'
import { db, type SyncOp } from './database'
import { mergeRemoteEvents, type RemoteEvent } from './merge-events'
import { redirectToLogin } from '../api/http'

const PAGE_SIZE = 500
type Position = { hlc_time: number; hlc_counter: number }
type PullPage = { events: RemoteEvent[]; cursor: Position; more?: boolean; failed_ops?: number[] }

const BASE_INTERVAL = 30_000     // 30 seconds
const MAX_INTERVAL = 300_000     // 5 minutes
const JITTER_RANGE = 5_000       // ±5 seconds
const MAX_RETRIES = 5            // server rejections before manual recovery

// WebSocket reconnection
const WS_BASE_DELAY = 1_000     // 1 second
const WS_MAX_DELAY = 30_000     // 30 seconds

// Reserve room for the request envelope and cursor under the API's 1 MiB cap.
const UPLOAD_BYTES = 1024 * 1024 - 512
const encoder = new TextEncoder()

function toWire(op: SyncOp) {
  return {
    operation_id: op.operationId,
    type: op.operationType,
    aggregate_id: op.aggregateId,
    data: JSON.parse(op.data),
    hlc_time: op.hlcTime,
    hlc_counter: op.hlcCounter,
  }
}

// Serialise legacy ID assignment across tabs before any requests can leave.
async function pendingOperations() {
  return db.transaction('rw', db.syncQueue, async () => {
    const pending = await db.syncQueue.orderBy('id').toArray()
    for (const op of pending) {
      if (!op.operationId && op.id) {
        op.operationId = uuid()
        await db.syncQueue.update(op.id, { operationId: op.operationId })
      }
    }
    return pending
  })
}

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
      const pending = await pendingOperations()
      const blocked = new Set<string>()
      let ops: SyncOp[] = []
      let bytes = 0
      for (const op of pending) {
        if (this.halted) return
        if (op.failure) blocked.add(op.aggregateId)
        if (blocked.has(op.aggregateId)) continue
        const size = encoder.encode(JSON.stringify(toWire(op))).length + 1
        if (size > UPLOAD_BYTES) {
          await db.syncQueue.update(op.id!, { failure: 'too-large' })
          blocked.add(op.aggregateId)
          continue
        }
        if (bytes + size > UPLOAD_BYTES) {
          if (!await this.sendBatch(ops, blocked, false)) return
          bytes = 0
          ops = []
          if (blocked.has(op.aggregateId)) continue
        }
        ops.push(op)
        bytes += size
      }
      await this.sendBatch(ops, blocked, true)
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

  private async sendBatch(ops: SyncOp[], blocked: Set<string>, pull: boolean) {
    if (this.halted) return
    const cursor = await db.syncState.get('cursor')
    const body = {
      operations: ops.map(toWire),
      limit: PAGE_SIZE,
      // First pull after seeding or upgrading also repairs missed creates.
      cursor: !pull ? undefined : cursor?.eventCursor
        ? { hlc_time: cursor.hlcTime, hlc_counter: cursor.hlcCounter }
        : { hlc_time: 0, hlc_counter: 0 },
    }

    let result = await this.request(body)
    if (!result) return

    const failedIndices = new Set<number>(result.failed_ops ?? [])

    const successOpIds: number[] = []
    for (const [i, op] of ops.entries()) {
      if (this.halted) return
      if (!op.id) continue
      if (!failedIndices.has(i)) {
        successOpIds.push(op.id)
        continue
      }
      // Leave dependent edits behind the failed operation in queue order.
      if (blocked.has(op.aggregateId)) continue
      blocked.add(op.aggregateId)
      const retryCount = (op.retryCount ?? 0) + 1
      const failure = retryCount > MAX_RETRIES ? 'rejected' : undefined
      await db.syncQueue.update(op.id, { retryCount, failure })
      if (failure) this.notify?.('An offline change needs attention')
    }
    if (this.halted) return
    await db.syncQueue.bulkDelete(successOpIds)
    if (!pull) return true

    // An empty pull (including a server-side read failure) cannot
    // confirm that a legacy cursor has been repaired.
    if (!result.events?.length || this.halted) {
      this.resetBackoff()
      return
    }

    const staged = { run: uuid(), count: 0 }
    try {
      // Keep network waits outside the transaction. Only the last page stays
      // in memory when committing the pull, even during a full history repair.
      if (result.more) {
        await db.replayPages.where('createdAt').below(Date.now() - 86_400_000).delete()
      }
      let previous = body.cursor
      while (result.more) {
        const next = result.cursor
        if (!next || !previous || next.hlc_time < previous.hlc_time ||
          (next.hlc_time === previous.hlc_time && next.hlc_counter <= previous.hlc_counter)) {
          throw new Error('Sync page did not advance')
        }
        if (this.halted) return
        await db.replayPages.put({ run: staged.run, page: staged.count++, createdAt: Date.now(), events: result.events })
        if (this.halted) return
        previous = next
        result = await this.request({ operations: [], limit: PAGE_SIZE, cursor: next })
        if (!result) return
        if (!result.events?.length || !result.cursor) throw new Error('Incomplete sync page')
      }
      if (this.halted) return
      if (!await mergeRemoteEvents(result.events, cursor, staged)) {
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
    } finally {
      if (staged.count && !this.halted) await db.replayPages.where('run').equals(staged.run).delete()
    }
    this.resetBackoff()
  }

  private async request(body: object): Promise<PullPage | undefined> {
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

    const result: PullPage = await res.json()
    if (this.halted) return

    return result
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
