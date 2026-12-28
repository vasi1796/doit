# Engineering guide for DoIt

DoIt is a self-hosted, offline-first task manager for a small number of people
using Safari on iPhone, iPad and Mac. A change should work across devices,
including when one goes offline and catches up later.

The Go API uses Chi, pgx and PostgreSQL. RabbitMQ connects it to the workers.
The React PWA uses Vite, Dexie and CodeMirror. Caddy serves the built frontend
and proxies the API. See the [system overview](docs/diagrams/006-system-overview.md)
and [Compose](docker-compose.yml) for the running services. The
[design document](docs/design-document.md) records the original scope.

## Working on a change

- Read the relevant [architecture decisions](docs/adr/) and trace the current
  caller, implementation and tests. Check the status of each decision.
- Keep each PR focused on one outcome. Branch from current `main`, use a
  descriptive name such as `fix/task-reorder` and make conventional commits
  such as `fix(web): preserve task order after reload`.
- Prefer the simplest implementation that meets the requirement. Extract a
  helper when it names a coherent operation or keeps a rule consistent across
  callers. Explain non-obvious constraints in comments.
- For a bug, capture the failing behaviour first. For a refactor, establish
  what must stay the same. Use table-driven tests when cases share a setup
  and assertion. A single scenario can be a standalone test.
- Preserve unrelated work. Flag changes to data formats, public contracts or
  access boundaries before implementing them. Obtain authorisation before
  publishing, deploying or performing irreversible operations.

## Follow a task through the system

1. A React component calls [operations.ts](web/src/db/operations.ts). The
   optimistic edit and its queued operation commit together in one Dexie
   transaction. Hooks read task, list and label data from IndexedDB through
   `useLiveQuery`. Keep transient UI state such as a draft in React.
2. The [sync engine](web/src/db/sync-engine.ts) batches operations for
   `POST /api/v1/sync`. Keep operation IDs stable on retry and retain failed
   edits in queue order. A request during an active sync schedules another
   pass. WebSocket messages prompt a pull. Polling covers missed messages.
3. The [Go API](api/cmd/api/main.go) routes REST and sync requests through
   handlers into the [domain](api/internal/domain/). Aggregates replay events,
   validate commands and produce new events. The command handler writes
   domain events and outbox rows in the same PostgreSQL transaction.
4. The outbox poller publishes to RabbitMQ. The projection worker updates
   read models asynchronously. The recurring worker creates the next task
   with a deterministic ID. The relay sends a sync ping to the event's user.
   Delivery can repeat, so workers and projections must be idempotent.
5. The client [decodes sync pages](web/src/db/sync-events.ts) and
   [merges incoming events](web/src/db/merge-events.ts) in order.
   Stage paged pulls and apply them atomically so the UI sees the final
   state. Advance the cursor only after a successful merge. Preserve recovery
   for existing databases, including older cursors and redelivered events.

### Data integrity and access

- Change tasks, subtasks, lists and labels through domain commands. Leave
  read model writes to projections and rebuilds. Preserve existing
  [event types](api/internal/eventstore/event.go), [payloads](api/internal/domain/payloads.go)
  and versions so historical events still replay.
- Use the hybrid logical clock (HLC) for causal order. Wall-clock times such
  as `completed_at` describe the action. Merge scalar fields independently
  by HLC, treating a Markdown description as one value. Use fractional
  positions for ordering and ordered add/remove events for label links.
  See [ADR-002](docs/adr/002-crdt-strategy.md) and
  [ADR-006](docs/adr/006-lww-for-markdown.md).
- Scope user data to the authenticated account. Verify ownership of aggregates
  and referenced entities before writing. Keep SQL parameterised. Validate
  external input, including the difference between an absent field and an
  explicit clear. Keep secrets, iCal feed tokens and personal data out of logs.
- Preserve [account binding](web/src/db/ensure-owner.ts) and offline access.
  An account switch must clear the previous account's data before sync starts.
  Keep development login restricted to local development.

## Go

- API binaries live in `api/cmd/`. See [handlers](api/internal/handler/) for
  HTTP decoding, user scoping and response helpers, [eventstore](api/internal/eventstore/)
  for persistence, and [projection](api/internal/projection/) for read models.
  The deployment receiver and worker have their own Go module in `deploy/`.
- Use `gofmt`. Define small interfaces at the point of use. Handle errors
  explicitly, wrap them with context and preserve causes for callers.
  Explain intentional best-effort handling. Use structured logs.
- Follow existing names such as `HandleComplete` and `TaskCompleted`.
  For changes to [OpenAPI](api/openapi.yaml), run `make generate` and review
  both generated files. The [Makefile](Makefile) expects `~/go/bin/oapi-codegen`
  and the web dependencies. Never edit `*.gen.go` or `*.gen.ts` by hand.

## React and TypeScript

- Use functional components, hooks and strict TypeScript. Validate untrusted
  data before relying on its type. Keep persisted state in Dexie and use
  context for shared UI concerns. Avoid duplicating the task store.
- Use Tailwind, shared colours in [constants.ts](web/src/constants.ts) and
  existing controls in [components/common](web/src/components/common/).
  Reuse the custom picker popovers. Use toasts for feedback and offer Undo
  for reversible destructive actions.
- Support Safari and WebKit without relying on Background Sync. Provide
  keyboard access, accessible names for controls, 44 × 44 px touch targets
  and input text of at least 16 px to avoid iOS auto-zoom.

## Local development and verification

Start with the [local setup](README.md#quick-start-for-local-development).
Use Go versions from [api/go.mod](api/go.mod) and [deploy/go.mod](deploy/go.mod)
and Node and npm as in [CI](.github/workflows/ci.yml). Keep local settings
out of Git. The API applies migrations on startup.

For local development outside the full stack, start the dependencies with
`docker compose up -d --wait postgres rabbitmq`. Export `DATABASE_URL` and
`RABBITMQ_URL` with the host addresses (`localhost:5432` and `localhost:5672`)
in each Go terminal. Keep the Compose service names in `.env`. Export
`JWT_SECRET` and `ALLOWED_EMAILS` in the API terminal. For local HTTP
testing only, `DEV_MODE=true SECURE_COOKIES=false make run` starts the API
with development login. Start the projection and recurring workers in
separate terminals with `go run ./cmd/worker` and
`go run ./cmd/worker-recurring` from `api/`. Run `make web-install` then
`make web-dev` at the root. Vite proxies to the API on port 8080.

Run affected checks and the existing suites for the changed area.

| Area | Commands from the repository root |
| --- | --- |
| Go formatting in both modules | `make fmt-check` to check, `make fmt` to format |
| API | `make vet`, `make test`, `make build` |
| Frontend | `make web-lint`, `make web-test`, `make web-build` |
| Generated web types | `cd web && npm run check:types` |
| WebKit on Linux, including visual comparisons | `cd web && npm run test:e2e` |
| Deployment module | `cd deploy && go vet ./... && go test ./... -race -count=1` |
| Compose and Caddy | `./scripts/test-deploy-isolation.sh`, `./scripts/test-caddy-healthcheck.sh` |

**Integration tests truncate tables.** Use a disposable PostgreSQL database
and RabbitMQ instance with no other consumers. Export `TEST_DATABASE_URL` and
`TEST_RABBITMQ_URL` for those instances. Verify both targets before migrating
and running the packages serially as in CI.

```sh
(
  set -eu
  : "${TEST_DATABASE_URL:?Set a disposable database URL}"
  : "${TEST_RABBITMQ_URL:?Set a disposable broker URL}"
  export TEST_DATABASE_URL TEST_RABBITMQ_URL
  DATABASE_URL="$TEST_DATABASE_URL" make migrate
  cd api
  go test -tags integration ./... -race -count=1 -p=1
)
```

For UI changes, check desktop and mobile WebKit. Install the browser with
`npx playwright install webkit` in `web/` if needed. Run `npm run test:functional`,
`npm run test:a11y` and `npm run test:visual` there to reproduce individual
CI steps. Wait for observable state and keep retries disabled. Review any
changes to the Linux visual baselines.

The [Playwright suites](web/playwright.config.ts) block service workers to
intercept API requests. For changes to caching or offline launch, also use
a production build served by Caddy. Test the first offline reopen separately
from a warm cache. For sync changes, reconnect a device with queued edits,
check both devices and reload. Report which checks ran and any gaps.

## Deployment

Follow [the deployment guide](docs/deployment.md). Merging to `main` can
trigger an automatic application deployment. The public webhook receiver
verifies signatures. Only the private deployment worker has access to Docker
and the writable checkout. A webhook acknowledgement confirms receipt.
Check worker completion and the live revision before declaring a release.
