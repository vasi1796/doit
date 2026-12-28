# From the outbox to workers and devices

```mermaid
flowchart TB
    OB[(PostgreSQL outbox)] -->|Claim batch| Poller[API outbox poller]
    Poller -->|Publish by event type| EX{{doit.events}}
    EX -.->|Publisher confirm| Poller
    Poller -.->|Mark published| OB
    EX -->|All events| QP[doit.projections]
    EX -->|TaskCompleted| QR[doit.recurring]
    EX -->|All events| QB[Exclusive relay queue]
    QP --> PW[Projection worker]
    QR --> RW[Recurring worker]
    QB --> Relay[WebSocket relay]
    PW --> RM[(Read models and snapshots)]
    RW --> ES[(Next task events and outbox rows)]
    Relay -->|Sync ping| Devices[Connected devices]
    QP -.->|Rejected| DLQ[doit.dead-letter]
    QR -.->|Rejected| DLQ
```

The [poller](../../api/internal/outbox/poller.go) claims rows with
`FOR UPDATE SKIP LOCKED`. Publisher confirms are bounded by
`RABBITMQ_PUBLISH_TIMEOUT`. A failure before the database commit can
lead to redelivery. See [ADR-003](../adr/003-rabbitmq-over-nats.md)
and [ADR-004](../adr/004-transactional-outbox.md).

- The [projection worker](../../api/cmd/worker/main.go) updates read
  models and snapshots in the same transaction. It retries projection
  failures using `PROJECTION_RETRY_MAX` and `PROJECTION_RETRY_DELAY`.
  It dead-letters malformed messages and exhausted retries.
- The [recurring worker](../../api/cmd/worker-recurring/main.go) handles
  `TaskCompleted`. It creates the next task with a deterministic ID and
  dead-letters decoding and processing failures directly.
- The [relay](../../api/internal/handler/ws_relay.go) has a separate
  exclusive queue. A ping triggers [a pull](007-data-loop.md), including
  on the device that completed a task.

## RabbitMQ reconnection

```mermaid
sequenceDiagram
    participant Worker
    participant Client as Go broker client
    participant MQ as RabbitMQ
    Worker->>Client: Consume and keep the current Reconnected signal
    MQ--xClient: Connection closes
    loop Until connected or stopped
        Client->>Client: Wait with exponential backoff and jitter
        Client->>MQ: Connect and open a channel
        Client->>MQ: Declare exchanges, queues and bindings
    end
    Client->>Client: Install the ready channel and a new signal
    Client-->>Worker: Close the previous signal
    Worker->>Client: Subscribe again
```

The [broker client](../../api/internal/broker/broker.go) listens for
`NotifyClose`. The base delay starts at one second and doubles up to
30 seconds before applying 25% jitter. The worker waits for the signal
if its delivery channel closes first.
