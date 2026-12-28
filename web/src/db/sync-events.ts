import type { Priority } from '../api/types'

export class InvalidSyncData extends Error {}

type Fields = Record<string, unknown>

function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function object(value: unknown): Fields {
  if (!isObject(value)) throw new InvalidSyncData('Expected an object')
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new InvalidSyncData('Expected a string')
  return value
}

function requiredText(value: unknown) {
  const result = text(value)
  if (!result) throw new InvalidSyncData('Missing required text')
  return result
}

function optionalText(value: unknown) {
  return value === undefined ? undefined : text(value)
}

function integer(value: unknown, minimum = 0) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new InvalidSyncData('Invalid integer')
  }
  return value
}

function priority(value: unknown): Priority {
  if (value === 0 || value === 1 || value === 2 || value === 3) return value
  throw new InvalidSyncData('Invalid priority')
}

function timestamp(value: unknown) {
  const stamp = text(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(stamp) ||
      !Number.isFinite(Date.parse(stamp))) {
    throw new InvalidSyncData('Invalid timestamp')
  }
  calendarDay(stamp.slice(0, 10))
  return stamp
}

function calendarDay(day: string) {
  const ms = Date.parse(day)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) {
    throw new InvalidSyncData('Invalid calendar day')
  }
  return day
}

// Older clients supply a calendar date. Go serialises the same day as a timestamp.
function dueDate(value: unknown) {
  if (value == null || value === '') return undefined
  const raw = text(value)
  return raw.length === 10 ? calendarDay(raw) : timestamp(raw).slice(0, 10)
}

function dueTime(value: unknown) {
  if (value == null || value === '') return undefined
  const time = text(value)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new InvalidSyncData('Invalid due time')
  return time
}

function recurrence(value: unknown) {
  if (value == null) return undefined
  const rule = text(value)
  if (!['', 'daily', 'weekly', 'monthly', 'yearly'].includes(rule)) {
    throw new InvalidSyncData('Invalid recurrence rule')
  }
  return rule
}

function deletion(p: Fields) {
  return { deleted_at: p.deleted_at === undefined ? undefined : timestamp(p.deleted_at) }
}

// Keep the event name and its decoded fields together. The merge switch narrows
// this union from the same code that validates the incoming JSON.
export type RemoteEvent = ReturnType<typeof decodeEvent>

export function decodeEvent(value: unknown) {
  const raw = object(value)
  const type = requiredText(raw.event_type)
  const header = {
    id: requiredText(raw.id),
    aggregate_id: requiredText(raw.aggregate_id),
    aggregate_type: requiredText(raw.aggregate_type),
    timestamp: timestamp(raw.timestamp),
    counter: integer(raw.counter),
    user_id: raw.user_id === undefined ? undefined : requiredText(raw.user_id),
    version: raw.version === undefined ? undefined : integer(raw.version, 1),
  }

  function read<T extends string, D>(event_type: T, aggregate: 'task' | 'list' | 'label', payload: (p: Fields) => D) {
    if (header.aggregate_type !== aggregate) throw new InvalidSyncData('Unexpected aggregate type')
    return { ...header, event_type, data: payload(object(raw.data)) }
  }

  switch (type) {
    case 'TaskCreated':
      return read(type, 'task', p => ({
        title: requiredText(p.title),
        description: optionalText(p.description),
        priority: p.priority === undefined ? 0 : priority(p.priority),
        due_date: dueDate(p.due_date),
        due_time: dueTime(p.due_time),
        list_id: p.list_id == null ? undefined : requiredText(p.list_id),
        position: text(p.position),
      }))
    case 'TaskTitleUpdated':
      return read(type, 'task', p => ({ title: requiredText(p.title) }))
    case 'TaskDescriptionUpdated':
      return read(type, 'task', p => ({ description: text(p.description) }))
    case 'TaskPriorityUpdated':
      return read(type, 'task', p => ({ priority: priority(p.priority) }))
    case 'TaskDueDateUpdated':
      return read(type, 'task', p => ({ due_date: dueDate(p.due_date) }))
    case 'TaskDueTimeUpdated':
      return read(type, 'task', p => ({ due_time: dueTime(p.due_time) }))
    case 'TaskRecurrenceUpdated':
      return read(type, 'task', p => ({ recurrence_rule: recurrence(p.recurrence_rule) }))
    case 'TaskCompleted':
      return read(type, 'task', p => ({ completed_at: timestamp(p.completed_at) }))
    case 'TaskUncompleted':
    case 'TaskRestored':
      return read(type, 'task', () => ({}))
    case 'TaskDeleted':
      return read(type, 'task', deletion)
    case 'TaskMoved':
      return read(type, 'task', p => ({
        list_id: p.list_id === null ? undefined : requiredText(p.list_id),
        position: text(p.position),
      }))
    case 'TaskReordered':
      return read(type, 'task', p => ({ position: text(p.position) }))
    case 'LabelAdded':
    case 'LabelRemoved':
      return read(type, 'task', p => ({ label_id: requiredText(p.label_id) }))
    case 'SubtaskCreated':
      return read(type, 'task', p => ({
        subtask_id: requiredText(p.subtask_id), title: requiredText(p.title), position: text(p.position),
      }))
    case 'SubtaskCompleted':
      return read(type, 'task', p => ({
        subtask_id: requiredText(p.subtask_id),
        completed_at: p.completed_at === undefined ? undefined : timestamp(p.completed_at),
      }))
    case 'SubtaskUncompleted':
      return read(type, 'task', p => ({ subtask_id: requiredText(p.subtask_id) }))
    case 'SubtaskTitleUpdated':
      return read(type, 'task', p => ({ subtask_id: requiredText(p.subtask_id), title: requiredText(p.title) }))
    case 'ListCreated':
      return read(type, 'list', p => ({
        name: requiredText(p.name), colour: optionalText(p.colour), icon: optionalText(p.icon), position: text(p.position),
      }))
    case 'ListDeleted':
      return read(type, 'list', deletion)
    case 'ListNameUpdated':
      return read(type, 'list', p => ({ name: requiredText(p.name) }))
    case 'ListColourUpdated':
      return read(type, 'list', p => ({ colour: text(p.colour) }))
    case 'ListReordered':
      return read(type, 'list', p => ({ position: text(p.position) }))
    case 'LabelCreated':
      return read(type, 'label', p => ({
        name: requiredText(p.name), colour: optionalText(p.colour), position: optionalText(p.position),
      }))
    case 'LabelDeleted':
      return read(type, 'label', deletion)
    case 'LabelNameUpdated':
      return read(type, 'label', p => ({ name: requiredText(p.name) }))
    case 'LabelColourUpdated':
      return read(type, 'label', p => ({ colour: text(p.colour) }))
    case 'LabelReordered':
      return read(type, 'label', p => ({ position: text(p.position) }))
    default:
      // A newer server may send payloads this client cannot interpret.
      return { ...header, event_type: 'Unknown' as const, name: type, data: undefined }
  }
}

// Acknowledgements and pulls can succeed independently. Check the failed indices
// before removing any queued edits, then decode the pull before staging it.
export function decodeResponse(value: unknown, operationCount: number) {
  const raw = object(value)
  const failed = new Set<number>()
  if (raw.failed_ops !== undefined) {
    if (!Array.isArray(raw.failed_ops)) throw new InvalidSyncData('Invalid operation results')
    for (const value of raw.failed_ops) {
      const index = integer(value)
      if (index >= operationCount) throw new InvalidSyncData('Invalid operation index')
      failed.add(index)
    }
  }
  if (!Array.isArray(raw.events)) throw new InvalidSyncData('Missing sync events')
  const events: unknown[] = raw.events
  return { failed, events, cursor: raw.cursor, more: raw.more }
}

export type SyncPosition = { hlc_time: number; hlc_counter: number }

export function decodePage(response: ReturnType<typeof decodeResponse>, previous: SyncPosition) {
  const { events, more = false } = response
  if (typeof more !== 'boolean') throw new InvalidSyncData('Invalid continuation flag')
  if (events.length === 0 && !more) return
  if (events.length === 0) throw new InvalidSyncData('Missing sync page')
  const raw = object(response.cursor)
  const cursor = {
    hlc_time: integer(raw.hlc_time),
    // Legacy microsecond events resume just before the next millisecond.
    hlc_counter: integer(raw.hlc_counter, -1),
  }
  if (cursor.hlc_time < previous.hlc_time ||
      (cursor.hlc_time === previous.hlc_time && cursor.hlc_counter <= previous.hlc_counter)) {
    throw new InvalidSyncData('Sync page did not advance')
  }
  return { events: events.map(decodeEvent), more, cursor }
}
