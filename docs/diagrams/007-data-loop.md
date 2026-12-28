# Startup and catch-up

The server exposes two data sources. A fresh installation can display
projected rows quickly. The event log then supplies changes, including
those the projection worker has yet to process.

```mermaid
flowchart TD
    Start["Open DoIt"] --> Owner["Check the local account binding"]
    Owner -->|Different account| Wipe["Clear the previous database"]
    Owner -->|Account unconfirmed by server| Pause["Pause sync"]
    Owner -->|Owner confirmed or offline| Cursor{"Stored cursor?"}
    Wipe --> Seed
    Cursor -->|No| Seed["Request tasks, lists and labels"]
    Cursor -->|Yes| Pull
    Seed -->|Read failed| Snapshots["Try aggregate snapshots"]
    Seed -->|Success| Store["Store seed and provisional cursor"]
    Snapshots -->|Success| Store
    Snapshots -->|Unavailable| Pull
    Store --> Pull["Pull from the event log"]
    Pull --> Merge["Commit the full pull before advancing the cursor"]
    Merge --> Wait["Wait for a change, ping, poll or foreground event"]
    Wait --> Pull
```

[Startup](../../web/src/hooks/useAppStartup.ts) can show a cached view
while it reconnects. A fresh database shows the animated launch screen
during the initial read. A 401 returns to sign-in. Other failed account
responses pause sync. Offline access can continue when the network is
unreachable. See the
[account check](../../web/src/db/ensure-owner.ts) for the distinction.

## Which cursor is used?

- [Initial sync](../../web/src/db/initial-sync.ts) fetches active, completed
  and deleted tasks plus lists and labels. If a read fails, it tries
  `GET /api/v1/snapshots`. The newest returned update time minus one
  millisecond gives a provisional boundary, clamped at zero.
- With no confirmed event cursor, the first pull starts at zero. For a
  positive provisional or legacy boundary, the client replays older events
  only for tasks missing at the start of the merge. This recovers skipped
  occurrences without replaying old edits onto existing tasks.
- After a successful non-empty merge the client persists the server's
  event position. Subsequent pulls use that cursor. An empty response
  leaves the previous cursor in place.

## Why the completing device sees the next occurrence

The [recurring worker](../../api/internal/recurring/recurring.go) creates
a separate task after the completion commits. The [relay](../../api/internal/handler/ws_relay.go)
pings all connected sessions for the user, including the device that
completed the task. A ping during an active sync schedules another pass.
Polling covers a missed ping. The WebSocket carries only `{"type":"sync"}`,
as described in [ADR-012](../adr/012-realtime-relay-thin-sync-pings.md).

The [WebKit tests](../../web/e2e/sync.spec.ts) cover rapid completions,
recovery of missed tasks, multi-page replay and retry after a bad page.
See [offline sync](003-offline-sync.md) for queue and merge behaviour.
