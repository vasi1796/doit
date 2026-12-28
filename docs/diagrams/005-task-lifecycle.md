# Task lifecycle and conflicts

Completion and deletion are independent flags in the
[task aggregate](../../api/internal/domain/task_aggregate.go). Restoring
a completed task returns it to Completed.

```mermaid
stateDiagram-v2
    [*] --> Active: TaskCreated
    Active --> Completed: TaskCompleted
    Completed --> Active: TaskUncompleted
    Active --> Deleted: TaskDeleted
    Completed --> DeletedCompleted: TaskDeleted
    Deleted --> Active: TaskRestored
    DeletedCompleted --> Completed: TaskRestored
    note right of Completed
        With a due date and repeat rule,
        the worker creates a separate task
        for the next occurrence.
    end note
```

## When two devices disagree

**Deletion.** [ADR-002](../adr/002-crdt-strategy.md) describes automatic
restoration on a concurrent edit or completion. The current aggregate
requires an explicit restore. If a deletion has committed by the time
the server loads the task, a new edit or completion is rejected. REST
returns 409 and sync reports the operation in `failed_ops`. The
[aggregate tests](../../api/internal/domain/task_aggregate_test.go)
cover edits and completion after deletion.

**Scalar fields.** The client compares hybrid logical clocks (HLCs)
per field, first by time and then by counter. The remote event wins a
tie. For older records without a field clock, the comparison falls back
to the task clock or its update time. The Markdown description is one
field ([ADR-006](../adr/006-lww-for-markdown.md)).

```mermaid
sequenceDiagram
    participant A as Device A
    participant Server as Event log
    participant B as Device B
    Note over A,B: Both start with title Groceries and priority 0
    A->>Server: UpdateTask with title Buy milk
    B->>Server: UpdateTask with priority 3
    Server-->>A: Pull includes TaskPriorityUpdated
    Server-->>B: Pull includes TaskTitleUpdated
    Note over A,B: Both show Buy milk with priority 3
```

**Lists and labels.** A [move](001-write-path-online.md) supplies both
list and position. A reorder changes position alone. The client applies
label additions and removals as ordered membership changes, as recorded
in the ADR-002 addendum. See the
[merge implementation](../../web/src/db/merge-events.ts).

**Recurring tasks.** The [worker](../../api/internal/recurring/recurring.go)
derives the next task ID from the completion event ID. Redelivery of
that event resolves to the same task. It copies references that are
still active for the user and drops deleted ones. The new task reaches
the [completing device](007-data-loop.md) through the regular sync path.
