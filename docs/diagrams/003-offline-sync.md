# Offline sync

[Quick Add](../../web/src/components/tasks/QuickAdd.tsx) uses the same
[local operations](../../web/src/db/operations.ts) online and offline.
A draft can produce several operations. The task, repeat rule, label links
and queue entries commit together in IndexedDB. If the last write fails,
the whole transaction rolls back and the form keeps its draft.

```mermaid
sequenceDiagram
    participant UI as React
    participant DB as IndexedDB
    participant Sync as SyncEngine
    participant API as Go API
    UI->>DB: Save edit and ordered operations in one transaction
    DB-->>UI: Live query shows the local change
    UI->>Sync: Schedule a sync
    Sync->>DB: Read pending operations and cursor
    Sync->>API: POST /api/v1/sync
    API-->>Sync: Operation results and first page of events
    Sync->>DB: Remove acknowledged operations
    loop While more pages remain
        Sync->>DB: Stage the decoded page in replayPages
        Sync->>API: Request the next page with no operations
        API-->>Sync: Events and next cursor
    end
    Sync->>DB: Merge staged pages and final page in one transaction
    DB-->>UI: Live queries see the final state
    Sync->>DB: Save the event cursor after the merge
```

## Uploads and retries

The [engine](../../web/src/db/sync-engine.ts) groups rapid changes for
500 ms and batches uploads under the API's 1 MiB request limit. Only the
last batch requests events. Each operation has a stable ID, including
older queued edits assigned an ID before their first upload.

- The [server](../../api/internal/handler/sync_handler.go) handles each
  operation separately. An acknowledged operation can cover several
  [field changes](001-write-path-online.md). A lost response can be retried
  with the same ID, even after the task has changed again.
- `failed_ops` lists zero-based indices in that request. The client keeps
  rejected edits and holds subsequent changes to the same aggregate behind
  them. Other tasks can still sync.
- A network failure leaves unacknowledged operations queued. Polling backs
  off from 30 seconds to five minutes with jitter. A 401 stops sync and
  returns to sign-in. The [owner check](../../web/src/db/ensure-owner.ts)
  handles a different account before its sync begins.
- After the initial rejection and five failed retries, the change remains
  on the device for [manual retry](../../web/src/components/common/FailedChanges.tsx).
  A single operation too large to send is flagged immediately. The user
  can shorten a task title or notes before retrying. Signing out clears
  local data, including unsent edits.

## Pulls and recovery

The [decoder](../../web/src/db/sync-events.ts) checks acknowledgement
indices before removing uploads. It then validates each page and its
cursor. Unknown event types are logged and skipped for compatibility.
Malformed known events, missing pages and non-advancing cursors stop
the pull. Acknowledged uploads stay acknowledged.

Only the [merge](../../web/src/db/merge-events.ts) changes the live task
tables. A failed merge rolls back all pages. The previous cursor remains
available for redelivery if a pull fails or the app closes before the
cursor is saved. See [startup and catch-up](007-data-loop.md) for how a
new device or an older database chooses its first cursor.
