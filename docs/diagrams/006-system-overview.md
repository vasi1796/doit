# System overview

DoIt has two ways to read task data. The PWA renders from IndexedDB
and catches up from the event log. REST clients read the projections
that the worker builds from the same events.

```mermaid
flowchart TB
    Browser["Safari PWA · IndexedDB"] <-->|HTTPS and WebSocket| Caddy
    Caddy <-->|API and auth| API["Go API"]
    API <-->|Commands and reads| DB[("PostgreSQL<br/>events, outbox and projections")]
    API -->|Publish outbox| MQ["RabbitMQ"]
    MQ -.->|Relay to connected sessions| API
    MQ --> Project["Projection worker"]
    MQ --> Recur["Recurring worker"]
    Project -->|Read models| DB
    Recur -->|Next occurrence| DB
    DB -->|Due tasks| Reminder["Reminder worker"]
    Reminder -.->|Web Push| Browser
```

Caddy serves the built PWA and proxies the API. The API and recurring
worker both use the Go domain code. The reminder worker runs on a timer.
The [rebuild command](../../api/cmd/rebuild/) can recreate the read models.

## Follow a change

| Question | Implementation |
| --- | --- |
| How does a task patch commit? | [REST and sync commands](001-write-path-online.md) |
| How do workers receive changes? | [Outbox, RabbitMQ and workers](002-async-pipeline.md) |
| What happens to an unsent edit? | [Offline sync and retry](003-offline-sync.md) |
| When does the screen change? | [Live queries and drafts](004-read-path.md) |
| What happens after deletion or completion? | [Task lifecycle and conflicts](005-task-lifecycle.md) |
| How does a device recover missed changes? | [Startup and catch-up](007-data-loop.md) |

## Deployment on a push to main

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant CI as GitHub Actions
    participant Receiver as Webhook receiver
    participant Worker as Private deploy worker
    participant Compose as Docker Compose
    par Verification
        GH->>CI: Run CI on the merge commit
    and Optional signed webhook
        GH->>Receiver: POST /deploy/webhook
        Receiver->>Receiver: Verify signature and main ref
        Receiver->>Worker: Connect to Unix socket
        Worker-->>Receiver: Acknowledge request
        Receiver-->>GH: HTTP 200
    end
    Note over Worker: One active deployment and at most one pending run
    Worker->>Worker: Fetch main and fast-forward the clean checkout
    Worker->>Compose: Build the five application services
    Worker->>Compose: Remove the previous web build container
    Worker->>Compose: Start those services with --no-deps
    Compose->>Compose: Copy built assets into the volume served by Caddy
```

The [receiver](../../deploy/main.go) and [worker](../../deploy/cmd/worker/main.go)
communicate through a Unix socket. Only the worker can change the checkout
or control Docker. An empty webhook secret disables deployments.

The worker runs one deployment at a time. Overlapping requests share
one pending run, which fetches the latest `main` when it starts. A restart
can lose the pending signal. The five services are `doit-api`, `web-build`,
`worker`, `worker-recurring` and `worker-reminder`. Updating infrastructure
or either deployment service requires a separate host operation.

Check CI, worker completion and the live revision separately. See the
[deployment guide](../deployment.md) and [Compose configuration](../../docker-compose.yml).
[ADR-013](../adr/013-single-compose-optional-deployer.md) records why the
webhook is optional. [ADR-014](../adr/014-isolate-deployer.md) describes
the receiver and worker split.
