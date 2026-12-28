import { useLiveQuery } from 'dexie-react-hooks'
import { db, type SyncOp } from '../../db/database'
import { getSyncEngine } from '../../db/sync-instance'
import { useToast } from '../../hooks/useToast'

export function FailedChanges() {
  const failed = useLiveQuery(() => db.syncQueue.filter(op => !!op.failure).toArray())
  const { toast } = useToast()
  if (!failed?.length) return null

  async function retry(op: SyncOp) {
    try {
      await db.transaction('rw', [db.tasks, db.syncQueue], async () => {
        const current = await db.syncQueue.get(op.id!)
        if (!current?.failure) return
        const data = JSON.parse(current.data)
        // Oversized rows have never been sent. Let the user shorten the
        // original note or title in the editor before explicitly retrying.
        if (current.failure === 'too-large' && ['CreateTask', 'UpdateTask'].includes(current.operationType)) {
          const task = await db.tasks.get(current.aggregateId)
          if (task && 'description' in data) data.description = task.description ?? ''
          if (task && 'title' in data) data.title = task.title
        }
        await db.syncQueue.update(op.id!, { data: JSON.stringify(data), failure: undefined, retryCount: 0 })
      })
      await getSyncEngine()?.sync()
    } catch {
      toast('Could not retry this change', 'error')
    }
  }

  return (
    <details className="mx-4 my-2 rounded-xl bg-bg-secondary px-4 text-sm">
      <summary className="cursor-pointer py-3 font-medium leading-5">
        {failed.length === 1 ? '1 unsynced change' : `${failed.length} unsynced changes`}
      </summary>
      <p>These changes are only on this device. Signing out will remove them.</p>
      <ul className="max-h-72 overflow-y-auto pb-2" aria-label="Unsynced changes">
        {failed.map(op => (
          <li key={op.id} className="mt-3 border-t border-separator pt-3">
            <strong>{op.operationType.replace(/([a-z])([A-Z])/g, '$1 $2')}</strong>
            <p>{op.failure === 'too-large' ? 'Upload too large. Shorten the task title or notes, then retry with the current text.' : 'The server rejected this change.'}</p>
            <details>
              <summary className="cursor-pointer py-3 leading-5">View change</summary>
              <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify({
                id: op.aggregateId, ...JSON.parse(op.data),
              }, null, 2)}</pre>
            </details>
            <button type="button" className="min-h-11 rounded-lg bg-bg px-4 font-medium"
              onClick={() => retry(op)}>Retry</button>
          </li>
        ))}
      </ul>
    </details>
  )
}
