import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/database'
import type { Task } from '../api/types'

export interface TaskFilter {
  /** true → only completed, false → only incomplete, undefined → both */
  completed?: boolean
  /** true → trash view (deleted only); otherwise deleted tasks are excluded */
  deleted?: boolean
  /** true → only tasks with no list */
  inbox?: boolean
  listId?: string
  labelId?: string
}

export function useTasks(filter: TaskFilter = {}) {
  const { completed, deleted, inbox, listId, labelId } = filter

  async function readTasks() {
    let collection = db.tasks.filter((t) => t.is_deleted === (deleted === true))
    if (deleted !== true && completed !== undefined) {
      collection = collection.and((t) => t.is_completed === completed)
    }

    if (inbox) {
      collection = collection.and((t) => !t.list_id)
    }

    if (listId) {
      collection = collection.and((t) => t.list_id === listId)
    }

    if (labelId) {
      const taskIds = await db.taskLabels.where('labelId').equals(labelId).toArray()
      const taskIdSet = new Set(taskIds.map((tl) => tl.taskId))
      collection = collection.and((t) => taskIdSet.has(t.id))
    }

    const results = await collection.sortBy('position')

    if (!results.length) return []

    const ids = results.map(t => t.id)
    const [subtasks, links] = await Promise.all([
      db.subtasks.where('taskId').anyOf(ids).sortBy('position'),
      db.taskLabels.where('taskId').anyOf(ids).toArray(),
    ])
    const labelIds = [...new Set(links.map(link => link.labelId))]
    const labels = labelIds.length ? await db.labels.bulkGet(labelIds) : []
    const byId = new Map(labelIds.map((id, i) => [id, labels[i]]))
    const children = groupByTask(subtasks)
    const assignments = groupByTask(links)

    return results.map((task): Task => ({
      ...task,
      subtasks: children.get(task.id) ?? [],
      labels: (assignments.get(task.id) ?? []).flatMap(link => byId.get(link.labelId) ?? []),
    }))
  }

  // Dexie subscribes after the first read resolves. Keep the joins in the
  // same transaction so a sync cannot commit between reading the task rows
  // and finishing their labels and subtasks, leaving the view stale.
  const tasks = useLiveQuery(
    () => db.transaction('r', [db.tasks, db.subtasks, db.taskLabels, db.labels], readTasks),
    [completed, deleted, inbox, listId, labelId],
  )

  return {
    tasks: tasks ?? [],
    loading: tasks === undefined,
  }
}

function groupByTask<T extends { taskId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const group = groups.get(row.taskId)
    if (group) group.push(row)
    else groups.set(row.taskId, [row])
  }
  return groups
}
