import { authAwareFetch } from './http'
import type { Label, List, Task } from './types'

// REST seeds an empty database. Local edits go through operations.ts and the sync queue.
async function get<T>(path: string): Promise<T> {
  const response = await authAwareFetch(`/api/v1${path}`)
  if (!response.ok) throw new Error(`Failed to load ${path} (HTTP ${response.status})`)
  return response.json()
}

function normalizeTask(task: Task): Task {
  return {
    ...task,
    due_date: task.due_date?.includes('T') ? task.due_date.split('T')[0] : task.due_date,
    due_time: task.due_time && task.due_time.length > 5 ? task.due_time.slice(0, 5) : task.due_time,
  }
}

export const api = {
  async listTasks(params: Record<string, string>): Promise<Task[]> {
    const tasks = await get<Task[]>(`/tasks?${new URLSearchParams(params)}`)
    return tasks.map(normalizeTask)
  },

  listLists(): Promise<List[]> {
    return get<List[]>('/lists')
  },

  listLabels(): Promise<Label[]> {
    return get<Label[]>('/labels')
  },
}
