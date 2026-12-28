import { TaskLoadingIndicator } from '../components/common/TaskLoadingScreen'
import * as operations from '../db/operations'
import { useTasks } from '../hooks/useTasks'
import { useToast } from '../hooks/useToast'
import { EmptyState } from '../components/common/EmptyState'
import { PriorityFlag } from '../components/common/PriorityDot'
import type { Task } from '../api/types'

function TrashItem({ task }: { task: Task }) {
  const { toast } = useToast()

  const handleRestore = async () => {
    try {
      await operations.restoreTask(task.id)
      toast('Task restored', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to restore', 'error')
    }
  }

  return (
    <div className="flex items-center gap-3 px-6 min-h-[44px] py-2 border-b border-separator">
      <PriorityFlag priority={task.priority} size={12} />
      <span className="flex-1 text-[15px] text-text-tertiary line-through truncate">{task.title}</span>
      <button
        onClick={handleRestore}
        className="text-accent text-sm font-semibold px-2 min-h-[44px] hover:text-accent-hover transition-colors"
      >
        Restore
      </button>
    </div>
  )
}

export function TrashPage() {
  const { tasks, loading } = useTasks({ deleted: true })

  return (
    <div>
      <div className="px-6 pt-6 pb-2">
        <h1 className="text-[28px] font-semibold text-text-primary tracking-tight">Trash</h1>
      </div>
      {tasks.length > 0 && (
        <p className="px-6 pb-3 text-sm text-text-secondary">
          Tasks stay in Trash until you restore them.
        </p>
      )}
      {loading ? (
        <TaskLoadingIndicator />
      ) : tasks.length === 0 ? (
        <EmptyState message="Trash is empty" hint="Deleted tasks will appear here" />
      ) : (
        tasks.map((task) => (
          <TrashItem key={task.id} task={task} />
        ))
      )}
    </div>
  )
}
