import { describe, expect, it } from 'vitest'
import { decodeEvent, decodePage, decodeResponse, InvalidSyncData, type RemoteEvent } from '../db/sync-events'

const timestamp = '2026-05-15T09:30:00.123456Z'
const base = { id: 'event', aggregate_id: 'item', aggregate_type: 'task', timestamp, counter: 0 }
const start = { hlc_time: 0, hlc_counter: 0 }
const cursor = { hlc_time: Date.parse(timestamp) + 1, hlc_counter: -1 }

const samples = {
  TaskCreated: ['task', { title: 'Dinner', position: 'a' }],
  TaskCompleted: ['task', { completed_at: timestamp }],
  TaskUncompleted: ['task', {}],
  TaskDeleted: ['task', { deleted_at: timestamp }],
  TaskRestored: ['task', {}],
  TaskMoved: ['task', { list_id: null, position: 'b' }],
  TaskReordered: ['task', { position: 'aO' }],
  TaskTitleUpdated: ['task', { title: 'Edited' }],
  TaskDescriptionUpdated: ['task', { description: '' }],
  TaskPriorityUpdated: ['task', { priority: 0 }],
  TaskRecurrenceUpdated: ['task', { recurrence_rule: '' }],
  TaskDueDateUpdated: ['task', {}],
  TaskDueTimeUpdated: ['task', {}],
  LabelAdded: ['task', { label_id: 'red' }],
  LabelRemoved: ['task', { label_id: 'red' }],
  SubtaskCreated: ['task', { subtask_id: 'step', title: 'First', position: 'a' }],
  SubtaskCompleted: ['task', { subtask_id: 'step', completed_at: timestamp }],
  SubtaskUncompleted: ['task', { subtask_id: 'step' }],
  SubtaskTitleUpdated: ['task', { subtask_id: 'step', title: 'Next' }],
  ListCreated: ['list', { name: 'Work', position: 'a' }],
  ListDeleted: ['list', { deleted_at: timestamp }],
  ListNameUpdated: ['list', { name: 'Home' }],
  ListColourUpdated: ['list', { colour: '#ffcc00' }],
  ListReordered: ['list', { position: 'b' }],
  LabelCreated: ['label', { name: 'Urgent', colour: '#ff0000' }],
  LabelDeleted: ['label', { deleted_at: timestamp }],
  LabelNameUpdated: ['label', { name: 'Later' }],
  LabelColourUpdated: ['label', { colour: '#00ff00' }],
  LabelReordered: ['label', { position: 'c' }],
} satisfies Record<Exclude<RemoteEvent['event_type'], 'Unknown'>, [string, object]>

describe('sync events', () => {
  for (const [event_type, [aggregate_type, data]] of Object.entries(samples)) {
    it(`decodes ${event_type} and refuses a missing payload`, () => {
      const event = { ...base, event_type, aggregate_type, data }
      expect(decodeEvent(event).event_type).toBe(event_type)
      expect(() => decodeEvent({ ...event, data: null })).toThrow(InvalidSyncData)
    })
  }

  it('accepts old creates and keeps unrelated properties out of the task', () => {
    const data = { title: 'Dinner', position: 'a', due_date: '2028-02-29T00:00:00+01:00', is_completed: true }
    const event = decodeEvent({ ...base, event_type: 'TaskCreated', data })
    expect(event.data).toEqual({ title: 'Dinner', position: 'a', due_date: '2028-02-29', priority: 0 })
    expect(event.data).not.toHaveProperty('is_completed')
  })

  it('keeps explicit clears as fields, including when the Go payload omitted the value', () => {
    for (const value of [null, '', undefined]) {
      const data = value === undefined ? {} : { due_date: value }
      expect(decodeEvent({ ...base, event_type: 'TaskDueDateUpdated', data }).data)
        .toStrictEqual({ due_date: undefined })
    }
    expect(decodeEvent({ ...base, event_type: 'TaskDueTimeUpdated', data: {} }).data)
      .toStrictEqual({ due_time: undefined })
  })

  it.each([
    ['TaskTitleUpdated', { title: 5 }],
    ['TaskDescriptionUpdated', {}],
    ['TaskPriorityUpdated', { priority: 1.5 }],
    ['TaskPriorityUpdated', { priority: 4 }],
    ['TaskCreated', { title: 'Title', position: 'a', priority: null }],
    ['TaskMoved', { position: 'a' }],
    ['TaskMoved', { list_id: false, position: 'a' }],
    ['TaskCompleted', { completed_at: 'bad date' }],
    ['TaskDeleted', { deleted_at: '2026-02-29T01:00:00Z' }],
    ['TaskDueDateUpdated', { due_date: '2026-02-29' }],
    ['TaskDueTimeUpdated', { due_time: '25:45' }],
    ['TaskRecurrenceUpdated', { recurrence_rule: 'never' }],
    ['SubtaskCreated', { title: 'Child', position: 'a' }],
    ['SubtaskCompleted', { subtask_id: 'step', completed_at: 42 }],
    ['LabelAdded', { label_id: [] }],
  ])('rejects invalid %s data', (event_type, data) => {
    expect(() => decodeEvent({ ...base, event_type, data })).toThrow(InvalidSyncData)
  })

  it.each([
    ['list', 'ListReordered', { position: 17 }],
    ['label', 'LabelCreated', { name: 'Later', colour: false }],
    ['list', 'ListNameUpdated', { name: [] }],
    ['label', 'LabelColourUpdated', {}],
  ])('rejects malformed %s updates from %s', (aggregate_type, event_type, data) => {
    expect(() => decodeEvent({ ...base, aggregate_type, event_type, data })).toThrow(InvalidSyncData)
  })

  it.each([
    { counter: -1 }, { counter: 0.5 }, { timestamp: 'today' }, { aggregate_id: '' },
    { aggregate_type: 'list' }, { event_type: null }, { id: 1 }, { version: 0 },
  ])('rejects a broken event envelope %j', changes => {
    expect(() => decodeEvent({ ...base, event_type: 'TaskRestored', data: {}, ...changes })).toThrow(InvalidSyncData)
  })
})

describe('sync pages', () => {
  const events = [{ ...base, event_type: 'FutureKind', data: [123] }]

  it('keeps a page of unknown events and a legacy microsecond cursor consumable', () => {
    const page = decodePage(decodeResponse({ events, cursor }, 0), start)
    expect(page?.events[0]).toMatchObject({ event_type: 'Unknown', name: 'FutureKind' })
    expect(page?.cursor).toEqual(cursor)
  })

  it.each([[-1], [1], ['0'], [0.5], null, '0'].map(failed => ({ failed })))(
    'rejects invalid operation results $failed', ({ failed }) => {
      expect(() => decodeResponse({ events: [], failed_ops: failed }, 1)).toThrow(InvalidSyncData)
    },
  )

  it.each([start, { ...cursor, hlc_counter: -2 }, { hlc_time: '5', hlc_counter: 0 }, null])(
    'rejects an invalid or non-advancing cursor %j', invalid => {
      expect(() => decodePage(decodeResponse({ events, cursor: invalid }, 0), start)).toThrow(InvalidSyncData)
    },
  )
})
