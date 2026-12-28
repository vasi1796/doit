# Reading tasks in React

The [startup flow](007-data-loop.md) seeds IndexedDB. Local edits and
remote merges then update the same tables. Dexie live queries refresh
the affected views after a transaction commits.

```mermaid
flowchart LR
    Seed[Initial read] --> DB[(IndexedDB)]
    Local[Optimistic writes] --> DB
    Merge[Committed pull] --> DB
    DB --> Tasks[useTasks]
    DB --> Lists[useLists]
    DB --> Labels[useLabels]
    DB --> Detail[useTaskDetail]
    Tasks --> Pages[Task views and counts]
    Lists --> Layout[Layout and sidebar]
    Labels --> Layout
    Detail --> Editor[Task detail]
```

| Hook | What the caller receives |
| --- | --- |
| [useTasks](../../web/src/hooks/useTasks.ts) | Tasks filtered by status, list or label and ordered by position. A single read transaction includes subtasks, label links and labels. |
| [useLists](../../web/src/hooks/useLists.ts) | Lists ordered by position. |
| [useLabels](../../web/src/hooks/useLabels.ts) | Labels ordered by position with a name fallback for older rows. |
| [useTaskDetail](../../web/src/hooks/useTaskDetail.ts) | The selected task with its subtasks and labels. |
| [useSyncStatus](../../web/src/hooks/useSyncStatus.ts) | Queue length from IndexedDB plus connectivity and sync activity from browser events. |

[AppLayout](../../web/src/components/layout/AppLayout.tsx) passes shared
lists, labels and the local day to the views. A task selection belongs
to a particular visit to a route. [Task detail](../../web/src/components/tasks/TaskDetail.tsx)
keeps the active title draft in React so an incoming priority or notes
change can refresh the task without replacing text being edited.

[ADR-007](../adr/007-dexie-as-state-management.md) describes the role
of Dexie. Account checks and settings such as calendar feed status make
their own HTTP requests.
