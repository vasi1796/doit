# Task commands over REST and sync

The PWA [queues edits locally](003-offline-sync.md). A direct REST
caller can also send a task patch. Both entry points build the same
[domain command](../../api/internal/domain/command_handler.go).

```mermaid
sequenceDiagram
    participant Client
    participant API as Go handlers
    participant Cmd as CommandHandler
    participant Task as TaskAggregate
    participant DB as PostgreSQL
    alt Direct REST request
        Client->>API: PATCH /api/v1/tasks/{id}
    else Queued operation
        Client->>API: POST /api/v1/sync with UpdateTask
    end
    API->>API: Decode the patch for the authenticated user
    API->>Cmd: UpdateTask
    Cmd->>DB: Load task history and verify ownership
    Cmd->>Task: Replay history and validate changes
    Task-->>Cmd: Field events with consecutive versions
    Cmd->>DB: Begin transaction
    opt Moving to a list
        Cmd->>DB: Check the destination in the user's event stream
    end
    Cmd->>DB: Append events and insert outbox rows
    Cmd->>DB: Commit
    Cmd-->>API: Success
    API-->>Client: 204 for REST or operation result in the sync response
```

A validation or persistence failure leaves the entire patch unapplied.
A sync request can contain several independent commands. Each has its own
outcome. The [asynchronous pipeline](002-async-pipeline.md) updates the
read models after the commit.

## Field presence matters

| Patch | Result |
| --- | --- |
| Non-empty `position` with no destination | `TaskReordered` changes only position. |
| A list UUID, optionally with a position | `TaskMoved` sets both. The server supplies a position if necessary. |
| `list_id: null` | Sync moves the task to Inbox. REST treats the field as omitted. |
| Empty string for `due_date` or `due_time` | Clears that value. Sync also accepts an explicit null for these fields. |

The [REST handler](../../api/internal/handler/task_handler.go) and
[sync decoder](../../api/internal/handler/sync_handler.go) preserve these
differences before calling `taskUpdateCommand`. See the
[reorder tests](../../api/internal/integration/reorder_test.go) and
[atomic edit tests](../../api/internal/integration/sync_flow_test.go).

For creation, `POST /api/v1/tasks` allocates an ID and returns it with
HTTP 201. A queued `CreateTask` uses the ID generated on the device.
Both append the creation event and its outbox entry together
([ADR-001](../adr/001-event-sourcing.md), [ADR-004](../adr/004-transactional-outbox.md)).
