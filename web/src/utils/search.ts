import type { Task } from '../api/types'

export function searchTasks(tasks: Task[], query: string): Task[] {
  const term = query.trim().toLowerCase()
  if (!term) return tasks
  return tasks.filter(task =>
    task.title.toLowerCase().includes(term) ||
    task.description?.toLowerCase().includes(term) ||
    task.labels?.some(label => label.name.toLowerCase().includes(term)),
  )
}
