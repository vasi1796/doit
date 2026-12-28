import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { FieldHLC } from '../db/database'

const { tasks, labels, queued } = vi.hoisted(() => ({
  tasks: new Map<string, Record<string, unknown>>(),
  labels: new Map<string, Record<string, unknown>>(),
  queued: [] as Record<string, unknown>[],
}))

vi.mock('../db/database', async (importOriginal) => {
  const { TASK_LWW_FIELDS } = await importOriginal<typeof import('../db/database')>()
  function makeTable(store: Map<string, Record<string, unknown>>) {
    return {
      get: async (id: string) => store.get(id),
      put: async (record: { id: string }) => {
        store.set(record.id, record)
      },
      update: async (id: string, changes: Record<string, unknown>) => {
        const existing = store.get(id)
        if (existing) store.set(id, { ...existing, ...changes })
      },
    }
  }
  return {
    TASK_LWW_FIELDS,
    db: {
      transaction: (_mode: string, _tables: unknown[], run: () => Promise<unknown>) => run(),
      tasks: makeTable(tasks),
      labels: makeTable(labels),
      taskLabels: { put: vi.fn() },
      syncQueue: {
        add: async (op: Record<string, unknown>) => {
          queued.push(op)
        },
      },
    },
  }
})

const T0 = Date.parse('2026-07-26T10:00:00Z')
vi.mock('../db/clock', () => ({
  clock: { now: () => ({ time: T0, counter: 7 }) },
}))

import * as operations from '../db/operations'
import { setSyncEngine } from '../db/sync-instance'
import type { SyncEngine } from '../db/sync-engine'

describe('operations — optimistic writes and sync queueing', () => {
  const nudge = vi.fn()

  beforeEach(() => {
    tasks.clear()
    labels.clear()
    queued.length = 0
    nudge.mockClear()
    setSyncEngine({ nudge } as unknown as SyncEngine)
  })

  afterEach(() => {
    setSyncEngine(null)
    vi.unstubAllGlobals()
  })

  it('updateTask stamps field_hlcs for exactly the changed fields, with the queued HLC', async () => {
    tasks.set('t1', {
      id: 't1',
      title: 'x',
      field_hlcs: { title: { time: 1, counter: 0 } },
    })

    await operations.updateTask('t1', { position: 'aO' })

    const task = tasks.get('t1')!
    const hlcs = task.field_hlcs as FieldHLC
    expect(hlcs.position).toEqual({ time: T0, counter: 7 })
    expect(hlcs.title).toEqual({ time: 1, counter: 0 })

    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatchObject({
      operationType: 'UpdateTask',
      aggregateId: 't1',
      hlcTime: T0,
      hlcCounter: 7,
    })
    expect(nudge).toHaveBeenCalledOnce()
  })

  it('createTask seeds per-field tracking for every merge-protected field', async () => {
    const id = await operations.createTask({ title: 'New', priority: 1, position: 'a' })

    const task = tasks.get(id)!
    const hlcs = task.field_hlcs as FieldHLC
    const allTaskFields = [
      'title', 'description', 'priority', 'due_date', 'due_time',
      'recurrence_rule', 'list_id', 'position', 'is_completed', 'is_deleted',
    ]
    for (const field of allTaskFields) {
      expect(hlcs[field]).toEqual({ time: T0, counter: 7 })
    }
    expect(queued[0]).toMatchObject({ operationType: 'CreateTask', aggregateId: id })
  })

  it('queues a complete Quick Add draft in command order before nudging sync once', async () => {
    const data = { title: 'Train', priority: 1, position: 'a' } as const
    const id = await operations.createTask(data, { recurrenceRule: 'weekly', labelIds: ['work', 'travel'] })

    expect(tasks.get(id)).toMatchObject({ ...data, recurrence_rule: 'weekly' })
    expect(queued.map(op => [op.aggregateId, op.operationType, JSON.parse(String(op.data))])).toEqual([
      [id, 'CreateTask', data],
      [id, 'UpdateTask', { recurrence_rule: 'weekly' }],
      [id, 'AddLabel', { label_id: 'work' }],
      [id, 'AddLabel', { label_id: 'travel' }],
    ])
    expect(nudge).toHaveBeenCalledOnce()
  })

  it('an update with only undefined fields queues nothing', async () => {
    labels.set('la1', { id: 'la1', name: 'Urgent' })

    await operations.updateLabel('la1', { name: undefined, colour: undefined })

    expect(queued).toHaveLength(0)
    expect(nudge).not.toHaveBeenCalled()
  })
})

it('queues explicit clears for optional task properties', async () => {
  queued.length = 0
  tasks.set('t', { id: 't', list_id: 'list', due_date: '2026-01-02', due_time: '12:30' })
  await operations.updateTask('t', { list_id: '', due_date: '', due_time: '' })
  expect(JSON.parse(String(queued[0].data))).toEqual({ list_id: null, due_date: null, due_time: null })
  expect(tasks.get('t')).toMatchObject({ list_id: undefined, due_date: undefined, due_time: undefined })
})
