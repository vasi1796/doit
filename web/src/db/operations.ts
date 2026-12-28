import { uuid } from './uuid'
import { removeList, removeLabelLinks } from './delete-entity'
import { db, TASK_LWW_FIELDS } from './database'
import type { FieldHLC } from './database'
import type { Table, UpdateSpec } from 'dexie'
import { clock } from './clock'
import { getSyncEngine } from './sync-instance'
import type { CreateTaskRequest, UpdateTaskRequest, CreateListRequest, CreateLabelRequest } from '../api/types'

export const SyncOpType = {
  CREATE_TASK: 'CreateTask',
  UPDATE_TASK: 'UpdateTask',
  COMPLETE_TASK: 'CompleteTask',
  UNCOMPLETE_TASK: 'UncompleteTask',
  DELETE_TASK: 'DeleteTask',
  RESTORE_TASK: 'RestoreTask',
  ADD_LABEL: 'AddLabel',
  REMOVE_LABEL: 'RemoveLabel',
  CREATE_SUBTASK: 'CreateSubtask',
  COMPLETE_SUBTASK: 'CompleteSubtask',
  UNCOMPLETE_SUBTASK: 'UncompleteSubtask',
  UPDATE_SUBTASK_TITLE: 'UpdateSubtaskTitle',
  CREATE_LIST: 'CreateList',
  DELETE_LIST: 'DeleteList',
  UPDATE_LIST: 'UpdateList',
  CREATE_LABEL: 'CreateLabel',
  DELETE_LABEL: 'DeleteLabel',
  UPDATE_LABEL: 'UpdateLabel',
} as const

/** HLC fields to write alongside every task mutation for proper LWW merge. */
function hlcFields() {
  const now = clock.now()
  return {
    hlc: now,
    fields: { updated_at: new Date().toISOString(), hlc_time: now.time, hlc_counter: now.counter },
  }
}

/** Build a FieldHLC map for the given field names using the provided HLC. */
function buildFieldHlcs(fieldNames: readonly string[], hlc: { time: number; counter: number }): FieldHLC {
  const result: FieldHLC = {}
  for (const name of fieldNames) {
    result[name] = { time: hlc.time, counter: hlc.counter }
  }
  return result
}

/** Merge new per-field HLCs into an existing task's field_hlcs. */
async function mergeLocalFieldHlcs(taskId: string, newFieldHlcs: FieldHLC): Promise<FieldHLC> {
  const task = await db.tasks.get(taskId)
  const existing = task?.field_hlcs ?? {}
  return { ...existing, ...newFieldHlcs }
}

async function queueOp(operationType: string, aggregateId: string, hlc: { time: number; counter: number }, data: Record<string, unknown> = {}) {
  await db.syncQueue.add({
    operationId: uuid(),
    operationType,
    aggregateId,
    data: JSON.stringify(data),
    hlcTime: hlc.time,
    hlcCounter: hlc.counter,
    createdAt: Date.now(),
  })
}

// Queue insertion and the optimistic edit must commit or roll back together.
async function write<T>(tables: Table[], change: () => Promise<T>): Promise<T> {
  const result = await db.transaction('rw', [...tables, db.syncQueue], change)
  getSyncEngine()?.nudge()
  return result
}

// ---------------------------------------------------------------------------
// Task operations
// ---------------------------------------------------------------------------

interface TaskOptions {
  recurrenceRule?: string
  labelIds?: string[]
}

export async function createTask(data: CreateTaskRequest, options: TaskOptions = {}): Promise<string> {
  return write([db.tasks, db.taskLabels], async () => {
    const id = uuid()
    const { hlc, fields } = hlcFields()

    const field_hlcs = buildFieldHlcs(TASK_LWW_FIELDS, hlc)

    await db.tasks.put({
      id,
      title: data.title,
      description: data.description,
      priority: data.priority,
      due_date: data.due_date,
      due_time: data.due_time,
      list_id: data.list_id,
      position: data.position,
      is_completed: false,
      is_deleted: false,
      created_at: new Date().toISOString(),
      field_hlcs,
      ...fields,
    })

    await queueOp(SyncOpType.CREATE_TASK, id, hlc, data)

    // The API takes separate commands. Commit the whole draft locally before
    // allowing a sync so a failed label or repeat rule leaves no partial task.
    if (options.recurrenceRule) {
      await applyTaskUpdate(id, { recurrence_rule: options.recurrenceRule })
    }
    for (const labelId of options.labelIds ?? []) await attachLabel(id, labelId)
    return id
  })
}

export async function updateTask(id: string, data: UpdateTaskRequest): Promise<void> {
  return write([db.tasks], () => applyTaskUpdate(id, data))
}

async function applyTaskUpdate(id: string, data: UpdateTaskRequest): Promise<void> {
  const { hlc, fields } = hlcFields()
  const local = { ...data }
  const payload: Record<string, unknown> = { ...data }
  for (const key of ['list_id', 'due_date', 'due_time'] as const) {
    if (key in data && !data[key]) {
      local[key] = undefined
      payload[key] = null
    }
  }
  const changedFields = Object.keys(data)
  const newFieldHlcs = buildFieldHlcs(changedFields, hlc)
  const field_hlcs = await mergeLocalFieldHlcs(id, newFieldHlcs)
  await db.tasks.update(id, { ...local, ...fields, field_hlcs })
  await queueOp(SyncOpType.UPDATE_TASK, id, hlc, payload)
}

export async function completeTask(id: string): Promise<void> {
  return write([db.tasks], async () => {
    const { hlc, fields } = hlcFields()
    const field_hlcs = await mergeLocalFieldHlcs(id, buildFieldHlcs(['is_completed'], hlc))
    await db.tasks.update(id, {
      is_completed: true,
      completed_at: new Date().toISOString(),
      field_hlcs,
      ...fields,
    })
    await queueOp(SyncOpType.COMPLETE_TASK, id, hlc)
  })
}

export async function uncompleteTask(id: string): Promise<void> {
  return write([db.tasks], async () => {
    const { hlc, fields } = hlcFields()
    const field_hlcs = await mergeLocalFieldHlcs(id, buildFieldHlcs(['is_completed'], hlc))
    await db.tasks.update(id, {
      is_completed: false,
      completed_at: undefined,
      field_hlcs,
      ...fields,
    })
    await queueOp(SyncOpType.UNCOMPLETE_TASK, id, hlc)
  })
}

export async function deleteTask(id: string): Promise<void> {
  return write([db.tasks], async () => {
    const { hlc, fields } = hlcFields()
    const field_hlcs = await mergeLocalFieldHlcs(id, buildFieldHlcs(['is_deleted'], hlc))
    await db.tasks.update(id, { is_deleted: true, field_hlcs, ...fields })
    await queueOp(SyncOpType.DELETE_TASK, id, hlc)
  })
}

export async function restoreTask(id: string): Promise<void> {
  return write([db.tasks], async () => {
    const { hlc, fields } = hlcFields()
    const field_hlcs = await mergeLocalFieldHlcs(id, buildFieldHlcs(['is_deleted'], hlc))
    await db.tasks.update(id, { is_deleted: false, field_hlcs, ...fields })
    await queueOp(SyncOpType.RESTORE_TASK, id, hlc)
  })
}

// ---------------------------------------------------------------------------
// Label-on-task operations
// ---------------------------------------------------------------------------

export async function addLabel(taskId: string, labelId: string): Promise<void> {
  return write([db.taskLabels], () => attachLabel(taskId, labelId))
}

async function attachLabel(taskId: string, labelId: string): Promise<void> {
  const { hlc } = hlcFields()
  await db.taskLabels.put({ taskId, labelId })
  await queueOp(SyncOpType.ADD_LABEL, taskId, hlc, { label_id: labelId })
}

export async function removeLabel(taskId: string, labelId: string): Promise<void> {
  return write([db.taskLabels], async () => {
    const { hlc } = hlcFields()
    await db.taskLabels.where({ taskId, labelId }).delete()
    await queueOp(SyncOpType.REMOVE_LABEL, taskId, hlc, { label_id: labelId })
  })
}

// ---------------------------------------------------------------------------
// Subtask operations
// ---------------------------------------------------------------------------

export async function createSubtask(taskId: string, data: { title: string; position: string }): Promise<string> {
  return write([db.subtasks], async () => {
    const id = uuid()
    const { hlc } = hlcFields()
    await db.subtasks.put({ id, taskId, title: data.title, is_completed: false, position: data.position })
    await queueOp(SyncOpType.CREATE_SUBTASK, taskId, hlc, { subtask_id: id, ...data })
    return id
  })
}

export async function completeSubtask(taskId: string, subtaskId: string): Promise<void> {
  return write([db.subtasks], async () => {
    const { hlc } = hlcFields()
    await db.subtasks.update(subtaskId, { is_completed: true })
    await queueOp(SyncOpType.COMPLETE_SUBTASK, taskId, hlc, { subtask_id: subtaskId })
  })
}

export async function uncompleteSubtask(taskId: string, subtaskId: string): Promise<void> {
  return write([db.subtasks], async () => {
    const { hlc } = hlcFields()
    await db.subtasks.update(subtaskId, { is_completed: false })
    await queueOp(SyncOpType.UNCOMPLETE_SUBTASK, taskId, hlc, { subtask_id: subtaskId })
  })
}

export async function updateSubtaskTitle(taskId: string, subtaskId: string, title: string): Promise<void> {
  return write([db.subtasks], async () => {
    const { hlc } = hlcFields()
    await db.subtasks.update(subtaskId, { title })
    await queueOp(SyncOpType.UPDATE_SUBTASK_TITLE, taskId, hlc, { subtask_id: subtaskId, title })
  })
}

// ---------------------------------------------------------------------------
// List operations
// ---------------------------------------------------------------------------

export async function createList(data: CreateListRequest): Promise<string> {
  return write([db.lists], async () => {
    const id = uuid()
    const { hlc } = hlcFields()
    await db.lists.put({
      id,
      name: data.name,
      colour: data.colour,
      icon: data.icon,
      position: data.position,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    await queueOp(SyncOpType.CREATE_LIST, id, hlc, data)
    return id
  })
}

export async function deleteList(id: string): Promise<void> {
  return write([db.lists, db.tasks], async () => {
    const { hlc } = hlcFields()
    await removeList(id)
    await queueOp(SyncOpType.DELETE_LIST, id, hlc)
  })
}

export async function updateList(id: string, data: { name?: string; colour?: string; position?: string }): Promise<void> {
  if (!Object.keys(pickDefined(data)).length) return
  return write([db.lists], async () => {
    await updateEntity(db.lists, SyncOpType.UPDATE_LIST, id, data, { updated_at: new Date().toISOString() })
  })
}

// ---------------------------------------------------------------------------
// Label operations
// ---------------------------------------------------------------------------

export async function createLabel(data: CreateLabelRequest): Promise<string> {
  return write([db.labels], async () => {
    const id = uuid()
    const { hlc } = hlcFields()
    await db.labels.put({ id, name: data.name, colour: data.colour, position: data.position })
    await queueOp(SyncOpType.CREATE_LABEL, id, hlc, data)
    return id
  })
}

export async function deleteLabel(id: string): Promise<void> {
  return write([db.labels, db.taskLabels], async () => {
    const { hlc } = hlcFields()
    await removeLabelLinks(id)
    await queueOp(SyncOpType.DELETE_LABEL, id, hlc)
  })
}

export async function updateLabel(id: string, data: { name?: string; colour?: string; position?: string }): Promise<void> {
  if (!Object.keys(pickDefined(data)).length) return
  return write([db.labels], async () => {
    await updateEntity(db.labels, SyncOpType.UPDATE_LABEL, id, data)
  })
}

/** Shared optimistic-write path for list/label edits: write only the
 * explicitly provided fields, stamp their per-field HLCs, queue one sync op. */
async function updateEntity<T extends { field_hlcs?: FieldHLC }>(
  table: Table<T>,
  opType: string,
  id: string,
  data: { name?: string; colour?: string; position?: string },
  extraChanges: Record<string, string> = {},
): Promise<void> {
  const entity = await table.get(id)
  if (!entity) {
    throw new Error(`${opType}: entity ${id} not found`)
  }
  const changed = pickDefined(data)
  const fieldNames = Object.keys(changed)

  const { hlc } = hlcFields()
  const field_hlcs = { ...entity.field_hlcs, ...buildFieldHlcs(fieldNames, hlc) }
  // UpdateSpec<T> cannot be checked structurally against a generic T
  await table.update(id, { ...changed, ...extraChanges, field_hlcs } as unknown as UpdateSpec<T>)
  await queueOp(opType, id, hlc, changed)
}

/** Strip undefined values so only explicitly provided fields are written and synced. */
function pickDefined(data: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

// ---------------------------------------------------------------------------
// User preferences (device-local, never synced)
// ---------------------------------------------------------------------------

/**
 * Write a local-only user preference. These are intentionally not queued
 * for sync — each device has its own UI state (theme, etc.).
 */
export async function setUserPreference(key: string, value: string): Promise<void> {
  await db.userPreferences.put({ key, value })
}
