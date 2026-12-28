import { removeList, removeLabelLinks } from './delete-entity'
import { db, TASK_LWW_FIELDS } from './database'
import type { FieldHLC, SyncCursor } from './database'
import type { Table, UpdateSpec } from 'dexie'
import { clock } from './clock'
import { compare, type HLCTimestamp } from '../hlc/hlc'
import { mergeLWW } from '../crdt/lww'
import type { Priority } from '../api/types'

// ---------------------------------------------------------------------------
// Typed payload interfaces for each event type
// ---------------------------------------------------------------------------

interface TaskCreatedPayload {
  title: string
  description?: string
  priority?: number
  due_date?: string
  due_time?: string
  list_id?: string
  position: string
}

interface TaskTitleUpdatedPayload {
  title: string
}

interface TaskDescriptionUpdatedPayload {
  description: string
}

interface TaskPriorityUpdatedPayload {
  priority: number
}

interface TaskDueDateUpdatedPayload {
  due_date?: string
}

interface TaskDueTimeUpdatedPayload {
  due_time?: string
}

interface TaskRecurrenceUpdatedPayload {
  recurrence_rule?: string
}

interface TaskCompletedPayload {
  completed_at: string
}

interface TaskMovedPayload {
  list_id: string | null
  position: string
}

interface TaskReorderedPayload {
  position: string
}

interface LabelOnTaskPayload {
  label_id: string
}

interface SubtaskCreatedPayload {
  subtask_id: string
  title: string
  position: string
}

interface SubtaskIdPayload {
  subtask_id: string
}

interface SubtaskTitleUpdatedPayload {
  subtask_id: string
  title: string
}

interface ListCreatedPayload {
  name: string
  colour?: string
  icon?: string
  position: string
}

interface ListNameUpdatedPayload {
  name: string
}

interface ListColourUpdatedPayload {
  colour: string
}

interface LabelNameUpdatedPayload {
  name: string
}

interface LabelColourUpdatedPayload {
  colour: string
}

interface LabelCreatedPayload {
  name: string
  colour?: string
  position?: string
}

interface ListReorderedPayload {
  position: string
}

interface LabelReorderedPayload {
  position: string
}

/**
 * A remote event received from the sync response.
 * Matches the Go eventstore.Event JSON shape.
 */
export interface RemoteEvent {
  id: string
  aggregate_id: string
  aggregate_type: string
  event_type: string
  user_id: string
  data: Record<string, unknown>
  timestamp: string  // ISO 8601
  counter: number
  version: number
}

/**
 * Commit a pull as one change so live queries never see intermediate history.
 * A failed write aborts the entire batch and leaves the cursor for redelivery.
 */
export async function mergeRemoteEvents(events: RemoteEvent[], previous?: SyncCursor, staged?: { run: string; count: number }): Promise<boolean> {
  try {
    await db.transaction('rw', [db.tasks, db.lists, db.labels, db.subtasks, db.taskLabels, db.replayPages], async () => {
      // A legacy wall-clock cursor may have skipped whole worker-created tasks.
      // Replay their history once, without reapplying old edits to existing rows.
      const repair = previous && !previous.eventCursor && previous.hlcTime > 0
        ? {
            boundary: { time: previous.hlcTime, counter: previous.hlcCounter },
            existing: new Set(await db.tasks.toCollection().primaryKeys()),
          }
        : null
      async function applyPage(page: RemoteEvent[]) {
        for (const event of page) {
          const hlc = { time: Date.parse(event.timestamp), counter: event.counter }
          if (repair && compare(hlc, repair.boundary) <= 0) {
            if (event.aggregate_type !== 'task' || repair.existing.has(event.aggregate_id)) continue
          }
          clock.update(hlc)
          await applyEvent(event, hlc)
        }
      }

      if (staged) {
        for (let i = 0; i < staged.count; i++) {
          const page = await db.replayPages.get([staged.run, i])
          if (!page) throw new Error('Missing sync page')
          await applyPage(page.events)
        }
      }
      await applyPage(events)
    })
    return true
  } catch (err) {
    console.warn('merge-events: failed to apply batch', err)
    return false
  }
}

const CREATE_ECHO_EXCLUDED = ['is_completed', 'is_deleted', 'recurrence_rule']

async function applyEvent(event: RemoteEvent, eventHLC: HLCTimestamp): Promise<void> {
  const aggId = event.aggregate_id
  const data = event.data
  const updatedAt = event.timestamp

  switch (event.event_type) {
    // ---- Task events ----
    case 'TaskCreated': {
      const p = data as unknown as TaskCreatedPayload
      const existingTask = await db.tasks.get(aggId)
      if (existingTask) {
        // Redelivered create (merge is at-least-once): per-field LWW so newer
        // local edits survive. is_completed/is_deleted/recurrence_rule are
        // excluded on purpose — a create payload carries no such facts, and
        // the server re-echoes the create with a fresh HLC that would beat an
        // in-flight local completion or recurrence edit.
        await mergeTaskField(aggId, eventHLC, {
          title: p.title,
          description: p.description,
          priority: (p.priority ?? 0) as Priority,
          due_date: p.due_date ? p.due_date.split('T')[0] : undefined,
          due_time: p.due_time,
          list_id: p.list_id ?? undefined,
          position: p.position,
        }, TASK_LWW_FIELDS.filter((f) => !CREATE_ECHO_EXCLUDED.includes(f)))
        break
      }
      const hlcEntry = { time: eventHLC.time, counter: eventHLC.counter }
      const field_hlcs: FieldHLC = {}
      for (const field of TASK_LWW_FIELDS) {
        field_hlcs[field] = hlcEntry
      }
      await db.tasks.put({
        id: aggId,
        title: p.title,
        description: p.description,
        priority: (p.priority ?? 0) as Priority,
        due_date: p.due_date ? p.due_date.split('T')[0] : undefined,
        due_time: p.due_time,
        list_id: p.list_id ?? undefined,
        position: p.position,
        is_completed: false,
        is_deleted: false,
        created_at: updatedAt,
        updated_at: updatedAt,
        hlc_time: eventHLC.time,
        hlc_counter: eventHLC.counter,
        field_hlcs,
      })
      break
    }

    case 'TaskTitleUpdated': {
      const p = data as unknown as TaskTitleUpdatedPayload
      await mergeTaskField(aggId, eventHLC, { title: p.title }, ['title'])
      break
    }

    case 'TaskDescriptionUpdated': {
      const p = data as unknown as TaskDescriptionUpdatedPayload
      await mergeTaskField(aggId, eventHLC, { description: p.description }, ['description'])
      break
    }

    case 'TaskPriorityUpdated': {
      const p = data as unknown as TaskPriorityUpdatedPayload
      await mergeTaskField(aggId, eventHLC, { priority: p.priority }, ['priority'])
      break
    }

    case 'TaskDueDateUpdated': {
      const p = data as unknown as TaskDueDateUpdatedPayload
      const dueDate = p.due_date ? p.due_date.split('T')[0] : undefined
      await mergeTaskField(aggId, eventHLC, { due_date: dueDate }, ['due_date'])
      break
    }

    case 'TaskDueTimeUpdated': {
      const p = data as unknown as TaskDueTimeUpdatedPayload
      await mergeTaskField(aggId, eventHLC, { due_time: p.due_time }, ['due_time'])
      break
    }

    case 'TaskRecurrenceUpdated': {
      const p = data as unknown as TaskRecurrenceUpdatedPayload
      await mergeTaskField(aggId, eventHLC, { recurrence_rule: p.recurrence_rule }, ['recurrence_rule'])
      break
    }

    case 'TaskCompleted': {
      const p = data as unknown as TaskCompletedPayload
      await mergeTaskField(aggId, eventHLC, {
        is_completed: true,
        completed_at: p.completed_at,
      }, ['is_completed'])
      break
    }

    case 'TaskUncompleted':
      await mergeTaskField(aggId, eventHLC, { is_completed: false, completed_at: undefined }, ['is_completed'])
      break

    case 'TaskDeleted':
      await mergeTaskField(aggId, eventHLC, { is_deleted: true }, ['is_deleted'])
      break

    case 'TaskRestored':
      await mergeTaskField(aggId, eventHLC, { is_deleted: false }, ['is_deleted'])
      break

    case 'TaskMoved': {
      const p = data as unknown as TaskMovedPayload
      await mergeTaskField(aggId, eventHLC, {
        list_id: p.list_id ?? undefined,
        position: p.position,
      }, ['list_id', 'position'])
      break
    }

    case 'TaskReordered': {
      const p = data as unknown as TaskReorderedPayload
      await mergeTaskField(aggId, eventHLC, {
        position: p.position,
      }, ['position'])
      break
    }

    // ---- Label-on-task events ----
    case 'LabelAdded': {
      const p = data as unknown as LabelOnTaskPayload
      await db.taskLabels.put({ taskId: aggId, labelId: p.label_id })
      break
    }

    case 'LabelRemoved': {
      const p = data as unknown as LabelOnTaskPayload
      await db.taskLabels.where({ taskId: aggId, labelId: p.label_id }).delete()
      break
    }

    // ---- Subtask events ----
    case 'SubtaskCreated': {
      const p = data as unknown as SubtaskCreatedPayload
      await db.subtasks.put({
        id: p.subtask_id,
        taskId: aggId,
        title: p.title,
        is_completed: false,
        position: p.position,
      })
      break
    }

    case 'SubtaskCompleted': {
      const p = data as unknown as SubtaskIdPayload
      await db.subtasks.update(p.subtask_id, { is_completed: true })
      break
    }

    case 'SubtaskUncompleted': {
      const p = data as unknown as SubtaskIdPayload
      await db.subtasks.update(p.subtask_id, { is_completed: false })
      break
    }

    case 'SubtaskTitleUpdated': {
      const p = data as unknown as SubtaskTitleUpdatedPayload
      await db.subtasks.update(p.subtask_id, { title: p.title })
      break
    }

    // ---- List events ----
    case 'ListCreated': {
      const p = data as unknown as ListCreatedPayload
      const existingList = await db.lists.get(aggId)
      if (!existingList) {
        await db.lists.put({
          id: aggId,
          name: p.name,
          colour: p.colour,
          icon: p.icon,
          position: p.position,
          created_at: updatedAt,
          updated_at: updatedAt,
        })
        break
      }
      // Redelivered create (merge is at-least-once): route the payload
      // through per-field LWW so tracked local edits with newer HLCs survive
      // instead of being clobbered by a whole-record put.
      await mergeEntityField(db.lists, aggId, eventHLC, 'name', p.name, { updated_at: updatedAt })
      if (p.colour !== undefined) {
        await mergeEntityField(db.lists, aggId, eventHLC, 'colour', p.colour, { updated_at: updatedAt })
      }
      await mergeEntityField(db.lists, aggId, eventHLC, 'position', p.position, { updated_at: updatedAt })
      break
    }

    case 'ListDeleted':
      await removeList(aggId)
      break

    case 'ListReordered': {
      const p = data as unknown as ListReorderedPayload
      await mergeEntityField(db.lists, aggId, eventHLC, 'position', p.position, { updated_at: updatedAt })
      break
    }

    case 'ListNameUpdated': {
      const p = data as unknown as ListNameUpdatedPayload
      await mergeEntityField(db.lists, aggId, eventHLC, 'name', p.name, { updated_at: updatedAt })
      break
    }

    case 'ListColourUpdated': {
      const p = data as unknown as ListColourUpdatedPayload
      await mergeEntityField(db.lists, aggId, eventHLC, 'colour', p.colour, { updated_at: updatedAt })
      break
    }

    // ---- Label events ----
    case 'LabelCreated': {
      const p = data as unknown as LabelCreatedPayload
      const existingLabel = await db.labels.get(aggId)
      if (!existingLabel) {
        await db.labels.put({
          id: aggId,
          name: p.name,
          colour: p.colour,
          position: p.position,
        })
        break
      }
      await mergeEntityField(db.labels, aggId, eventHLC, 'name', p.name)
      if (p.colour !== undefined) {
        await mergeEntityField(db.labels, aggId, eventHLC, 'colour', p.colour)
      }
      if (p.position !== undefined) {
        await mergeEntityField(db.labels, aggId, eventHLC, 'position', p.position)
      }
      break
    }

    case 'LabelDeleted':
      await removeLabelLinks(aggId)
      break

    case 'LabelReordered': {
      const p = data as unknown as LabelReorderedPayload
      await mergeEntityField(db.labels, aggId, eventHLC, 'position', p.position)
      break
    }

    case 'LabelNameUpdated': {
      const p = data as unknown as LabelNameUpdatedPayload
      await mergeEntityField(db.labels, aggId, eventHLC, 'name', p.name)
      break
    }

    case 'LabelColourUpdated': {
      const p = data as unknown as LabelColourUpdatedPayload
      await mergeEntityField(db.labels, aggId, eventHLC, 'colour', p.colour)
      break
    }

    default:
      // Unknown types are logged and skipped, not failed: a newer client's
      // event must not wedge this device's cursor behind it forever.
      console.warn('merge-events: unknown event type', event.event_type, event.id)
  }
}

/**
 * Decide whether an incoming event wins the LWW race for a single field,
 * returning the per-field HLC map to store. Rows without tracking for the
 * field treat the remote event as newer; tie-breaking is delegated to
 * mergeLWW so lists/labels and tasks share one conflict rule.
 */
export function applyFieldLWW(
  fieldHlcs: FieldHLC | undefined,
  field: string,
  eventHLC: HLCTimestamp,
): { wins: boolean; fieldHlcs: FieldHLC } {
  const local = fieldHlcs?.[field]
  const localHLC: HLCTimestamp = local
    ? { time: local.time, counter: local.counter }
    : { time: 0, counter: 0 }

  const [remoteWins] = mergeLWW(false, localHLC, true, eventHLC)
  if (remoteWins) {
    return {
      wins: true,
      fieldHlcs: { ...fieldHlcs, [field]: { time: eventHLC.time, counter: eventHLC.counter } },
    }
  }
  return { wins: false, fieldHlcs: fieldHlcs ?? {} }
}

/** Per-field LWW merge for list/label rows (one helper for both tables). */
async function mergeEntityField<T extends { field_hlcs?: FieldHLC }>(
  table: Table<T>,
  id: string,
  eventHLC: HLCTimestamp,
  field: 'name' | 'colour' | 'position',
  value: string,
  extraChanges: Record<string, string> = {},
): Promise<void> {
  const local = await table.get(id)
  if (!local) {
    // Entity doesn't exist locally — skip (its create event should arrive first)
    return
  }
  const { wins, fieldHlcs } = applyFieldLWW(local.field_hlcs, field, eventHLC)
  if (wins) {
    const change = { [field]: value }
    // UpdateSpec<T> cannot be checked structurally against a generic T
    await table.update(id, { ...change, ...extraChanges, field_hlcs: fieldHlcs } as unknown as UpdateSpec<T>)
  }
}

/**
 * LWW merge for task fields using per-field HLC tracking.
 * Each field has its own HLC timestamp, so concurrent updates to different
 * fields never conflict. Only applies each field if the event's HLC is newer
 * than that specific field's HLC.
 *
 * @param fieldNames - the field(s) whose HLC should be checked/updated
 */
async function mergeTaskField(
  taskId: string,
  eventHLC: HLCTimestamp,
  fields: Record<string, unknown>,
  fieldNames: string[],
): Promise<void> {
  const local = await db.tasks.get(taskId)
  if (!local) {
    // Task doesn't exist locally — skip (TaskCreated event should arrive first)
    return
  }

  const fieldHlcs: FieldHLC = local.field_hlcs ? { ...local.field_hlcs } : {}

  // Fallback HLC for tasks that predate per-field tracking
  const fallbackHLC: HLCTimestamp = {
    time: local.hlc_time ?? new Date(local.updated_at).getTime(),
    counter: local.hlc_counter ?? 0,
  }

  // Check if the remote event wins for ALL specified fields
  // (fields from the same event share the same HLC, so they win or lose together)
  let anyFieldWins = false
  for (const fieldName of fieldNames) {
    const localFieldHLC: HLCTimestamp = fieldHlcs[fieldName]
      ? { time: fieldHlcs[fieldName].time, counter: fieldHlcs[fieldName].counter }
      : fallbackHLC

    const [, winnerHLC] = mergeLWW(null, localFieldHLC, null, eventHLC)
    if (compare(winnerHLC, eventHLC) === 0) {
      anyFieldWins = true
      fieldHlcs[fieldName] = { time: eventHLC.time, counter: eventHLC.counter }
    }
  }

  if (anyFieldWins) {
    // Only apply fields that actually won their per-field comparison
    const winningFields: Record<string, unknown> = {}
    for (const fieldName of fieldNames) {
      if (
        fieldHlcs[fieldName] &&
        fieldHlcs[fieldName].time === eventHLC.time &&
        fieldHlcs[fieldName].counter === eventHLC.counter
      ) {
        // This field's HLC was updated to the event's HLC — it won
        if (fieldName in fields) {
          winningFields[fieldName] = fields[fieldName]
        }
      }
    }

    // Also include non-field-tracked companion values (e.g., completed_at alongside is_completed)
    for (const key of Object.keys(fields)) {
      if (!fieldNames.includes(key)) {
        winningFields[key] = fields[key]
      }
    }

    // Update task-level HLC if event is newer (backward compat)
    const taskLevelHLC: HLCTimestamp = {
      time: local.hlc_time ?? new Date(local.updated_at).getTime(),
      counter: local.hlc_counter ?? 0,
    }
    const [, taskWinnerHLC] = mergeLWW(null, taskLevelHLC, null, eventHLC)
    const taskHlcUpdate = compare(taskWinnerHLC, eventHLC) === 0
      ? { hlc_time: eventHLC.time, hlc_counter: eventHLC.counter }
      : {}

    await db.tasks.update(taskId, {
      ...winningFields,
      updated_at: new Date(eventHLC.time).toISOString(),
      field_hlcs: fieldHlcs,
      ...taskHlcUpdate,
    })
  }
}
