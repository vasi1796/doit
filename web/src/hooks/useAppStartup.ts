import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/database'
import { initialSync } from '../db/initial-sync'
import { ensureDbOwner, OwnerCheckError } from '../db/ensure-owner'
import { SyncEngine } from '../db/sync-engine'
import { setSyncEngine } from '../db/sync-instance'
import { useToast } from './useToast'

export function useAppStartup() {
  // Keep cached views available while reconnecting. On an empty device,
  // wait for the seed before mounting views that would show an empty list.
  const cached = useLiveQuery(async () => !!(await db.syncState.get('cursor')))
  const [boot, setBoot] = useState<'loading' | 'ready' | 'paused'>('loading')

  // Verify the DB belongs to the signed-in account, populate IndexedDB from
  // the server, then start the sync engine — strictly in that order, so a
  // previous user's rows and queued ops can never sync under this session.
  const { toast } = useToast()
  useEffect(() => {
    const engine = new SyncEngine()
    engine.setNotifier((message) => toast(message, 'error'))
    let cancelled = false
    ensureDbOwner()
      .then(async () => {
        if (cancelled) return
        await initialSync().catch(() => {}) // may be offline — sync retries
        if (cancelled) return
        setSyncEngine(engine)
        engine.start()
        setBoot('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setBoot('paused')
        if (err instanceof OwnerCheckError) {
          toast('Could not verify your account — sync is paused, reload to retry', 'error')
        }
      })

    return () => {
      cancelled = true
      engine.stop()
      setSyncEngine(null)
    }
  }, [toast])

  if (cached || boot === 'ready') return 'ready'
  if (boot === 'paused') return 'paused'
  return cached === undefined ? 'checking' : 'loading'
}
