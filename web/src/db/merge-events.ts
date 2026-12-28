import { removeList, removeLabelLinks } from './delete-entity'
import { db, TASK_LWW_FIELDS } from './database'
import type { FieldHLC, SyncCursor } from './database'
import { clock } from './clock'
import { compare, type HLCTimestamp } from '../hlc/hlc'
import { mergeLWW } from '../crdt/lww'
import type { RemoteEvent } from './sync-events'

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

async function applyEvent(event: RemoteEvent, eventHLC: HLCTimestamp): Promise<void> {
  const aggId = event.aggregate_id
  const { event_type, data } = event
  const updatedAt = event.timestamp

  switch (event_type) {
    // ---- Task events ----
    case 'TaskCreated': {
      const existingTask = await db.tasks.get(aggId)
      if (existingTask) {
        // Only the fields decoded from a create can compete with local edits.
        // Completion, deletion and recurrence have their own events.
        await mergeTaskField(aggId, eventHLC, data, Object.keys(data))
        break
      }
      const hlcEntry = { time: eventHLC.time, counter: eventHLC.counter }
      const field_hlcs: FieldHLC = {}
      for (const field of TASK_LWW_FIELDS) {
        field_hlcs[field] = hlcEntry
      }
      await db.tasks.put({
        id: aggId,
        ...data,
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

    case 'TaskTitleUpdated':
    case 'TaskDescriptionUpdated':
    case 'TaskPriorityUpdated':
    case 'TaskDueDateUpdated':
    case 'TaskDueTimeUpdated':
    case 'TaskRecurrenceUpdated':
    case 'TaskMoved':
    case 'TaskReordered':
      await mergeTaskField(aggId, eventHLC, data, Object.keys(data))
      break

    case 'TaskCompleted': {
      await mergeTaskField(aggId, eventHLC, {
        is_completed: true,
        completed_at: data.completed_at,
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

    // ---- Label-on-task events ----
    case 'LabelAdded': {
      await db.taskLabels.put({ taskId: aggId, labelId: data.label_id })
      break
    }

    case 'LabelRemoved': {
      await db.taskLabels.where({ taskId: aggId, labelId: data.label_id }).delete()
      break
    }

    // ---- Subtask events ----
    case 'SubtaskCreated': {
      await db.subtasks.put({
        id: data.subtask_id,
        taskId: aggId,
        title: data.title,
        is_completed: false,
        position: data.position,
      })
      break
    }

    case 'SubtaskCompleted': {
      await db.subtasks.update(data.subtask_id, { is_completed: true })
      break
    }

    case 'SubtaskUncompleted': {
      await db.subtasks.update(data.subtask_id, { is_completed: false })
      break
    }

    case 'SubtaskTitleUpdated': {
      await db.subtasks.update(data.subtask_id, { title: data.title })
      break
    }

    // ---- List events ----
    case 'ListCreated': {
      const existingList = await db.lists.get(aggId)
      if (!existingList) {
        await db.lists.put({
          id: aggId,
          name: data.name,
          colour: data.colour,
          icon: data.icon,
          position: data.position,
          created_at: updatedAt,
          updated_at: updatedAt,
        })
        break
      }
      // Redelivered create (merge is at-least-once): route the payload
      // through per-field LWW so tracked local edits with newer HLCs survive
      // instead of being clobbered by a whole-record put.
      await mergeEntityField(db.lists, aggId, eventHLC, 'name', data.name, { updated_at: updatedAt })
      if (data.colour !== undefined) {
        await mergeEntityField(db.lists, aggId, eventHLC, 'colour', data.colour, { updated_at: updatedAt })
      }
      await mergeEntityField(db.lists, aggId, eventHLC, 'position', data.position, { updated_at: updatedAt })
      break
    }

    case 'ListDeleted':
      await removeList(aggId)
      break

    case 'ListReordered': {
      await mergeEntityField(db.lists, aggId, eventHLC, 'position', data.position, { updated_at: updatedAt })
      break
    }

    case 'ListNameUpdated': {
      await mergeEntityField(db.lists, aggId, eventHLC, 'name', data.name, { updated_at: updatedAt })
      break
    }

    case 'ListColourUpdated': {
      await mergeEntityField(db.lists, aggId, eventHLC, 'colour', data.colour, { updated_at: updatedAt })
      break
    }

    // ---- Label events ----
    case 'LabelCreated': {
      const existingLabel = await db.labels.get(aggId)
      if (!existingLabel) {
        await db.labels.put({
          id: aggId,
          name: data.name,
          colour: data.colour,
          position: data.position,
        })
        break
      }
      await mergeEntityField(db.labels, aggId, eventHLC, 'name', data.name)
      if (data.colour !== undefined) {
        await mergeEntityField(db.labels, aggId, eventHLC, 'colour', data.colour)
      }
      if (data.position !== undefined) {
        await mergeEntityField(db.labels, aggId, eventHLC, 'position', data.position)
      }
      break
    }

    case 'LabelDeleted':
      await removeLabelLinks(aggId)
      break

    case 'LabelReordered': {
      await mergeEntityField(db.labels, aggId, eventHLC, 'position', data.position)
      break
    }

    case 'LabelNameUpdated': {
      await mergeEntityField(db.labels, aggId, eventHLC, 'name', data.name)
      break
    }

    case 'LabelColourUpdated': {
      await mergeEntityField(db.labels, aggId, eventHLC, 'colour', data.colour)
      break
    }

    case 'Unknown':
      // Unknown types are logged and skipped, not failed: a newer client's
      // event must not wedge this device's cursor behind it forever.
      console.warn('merge-events: unknown event type', event.name, event.id)
      break

    default:
      event satisfies never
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
async function mergeEntityField(
  table: typeof db.lists | typeof db.labels,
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
    await table.update(id, { [field]: value, ...extraChanges, field_hlcs: fieldHlcs })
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

  // Compare each field independently against its latest local edit.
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
