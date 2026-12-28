import { TaskLoadingIndicator } from '../common/TaskLoadingScreen'
import { useCallback } from 'react'
import { AnimatePresence } from 'framer-motion'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable'
import type { Task } from '../../api/types'
import { SortableTaskItem } from './TaskItem'
import { EmptyState } from '../common/EmptyState'
import { useToast } from '../../hooks/useToast'
import { computeDropPosition } from '../../utils/reorder'
import * as operations from '../../db/operations'

interface TaskListProps {
  tasks: Task[]
  loading: boolean
  emptyMessage?: string
  emptyHint?: string
  emptyAction?: { label: string; onClick: () => void }
  onTaskSelect: (id: string) => void
}

export function TaskList({ tasks, loading, emptyMessage, emptyHint, emptyAction, onTaskSelect }: TaskListProps) {
  const { toast } = useToast()
  const pointerSensor = useSensor(PointerSensor, {
    activationConstraint: { distance: 8 },
  })
  const touchSensor = useSensor(TouchSensor, {
    activationConstraint: { delay: 500, tolerance: 5 },
  })
  const keyboardSensor = useSensor(KeyboardSensor, {
    coordinateGetter: sortableKeyboardCoordinates,
  })
  const sensors = useSensors(pointerSensor, touchSensor, keyboardSensor)

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      if (!over || active.id === over.id) return
      const position = computeDropPosition(tasks, String(active.id), String(over.id))
      if (!position) return
      operations.updateTask(String(active.id), { position }).catch((err) => {
        toast(err instanceof Error ? err.message : 'Failed to reorder', 'error')
      })
    },
    [tasks, toast],
  )

  if (loading) return <TaskLoadingIndicator />

  if (tasks.length === 0) {
    return <EmptyState message={emptyMessage} hint={emptyHint} action={emptyAction} />
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div className="divide-y divide-separator">
          <AnimatePresence initial={false}>
            {tasks.map((task) => (
              <SortableTaskItem
                key={task.id}
                task={task}
                onSelect={onTaskSelect}
              />
            ))}
          </AnimatePresence>
        </div>
      </SortableContext>
    </DndContext>
  )
}
