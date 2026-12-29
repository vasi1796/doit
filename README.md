# DoIt

DoIt is a self-hosted task manager for Safari on iPhone, iPad and Mac. The
React PWA saves edits in IndexedDB and syncs them with a Go API. PostgreSQL
stores the event history. RabbitMQ delivers events to the projection and
recurring task workers.

## Quick start for local development

Use Docker Compose, Make, Node.js and npm. [CI](.github/workflows/ci.yml)
runs on Node 20. Vite requires 20.19+ on that line or 22.12+ on newer lines.

1. Use a development checkout with its own database and broker. Copy
   [`.env.example`](.env.example) to `.env` if the file is missing.
2. Choose separate local passwords for PostgreSQL and RabbitMQ. Set
   `POSTGRES_PASSWORD`, `RABBITMQ_PASSWORD` and the matching password in
   `RABBITMQ_URL`. Keep `rabbitmq` as the broker hostname inside Compose.
   Use URL-safe values such as the output of `openssl rand -hex 32`.
   Generate a separate value for `JWT_SECRET`.
3. Set `ALLOWED_EMAILS=dev@example.test` and
   `CORS_ORIGINS=http://localhost:5173`. Start the following services from
   the repository root. The login override is for local HTTP development only.

```sh
docker compose up -d --wait postgres rabbitmq
DEV_MODE=true SECURE_COOKIES=false docker compose up -d --build --wait doit-api worker worker-recurring
make web-install
make web-dev
```

Open [the local login page](http://localhost:5173/login), enter
`dev@example.test` and select **Dev Login**. Create a task in Inbox and
reload. Open a second browser profile with the same account to confirm
that the task syncs. The API applies migrations on startup. The projection
worker updates REST reads asynchronously. Completing a task with a repeat
rule and a due date triggers the recurring worker to create its next occurrence.

For Go development outside Docker, follow the
[engineering guide](AGENTS.md#local-development-and-verification). For a
self-hosted installation with Caddy, TLS and Google sign-in, follow the
[deployment guide](docs/deployment.md) with `DEV_MODE=false` and
`SECURE_COOKIES=true`.

## Working offline

On the first online visit, let DoIt finish loading and syncing your tasks.
The production service worker saves the app, including its JavaScript and
CSS, during installation. You can then reopen it offline without reloading
online first.

You can keep editing with no connection. Once connected, DoIt retries
queued changes. If DoIt flags an unsynced change, expand it to inspect
the edit and select **Retry**. Signing out removes local data, including
any edits that have yet to reach the server.

## Development and checks

Start with the [engineering guide](AGENTS.md) for Go and React conventions,
the [system overview](docs/diagrams/006-system-overview.md) for the running
services and the [decision records](docs/adr/) for the design history.

Run the relevant checks from the repository root. The Go toolchains are
specified in [api/go.mod](api/go.mod) and [deploy/go.mod](deploy/go.mod).

```sh
make fmt-check vet test build
make web-lint web-test web-build
(cd web && npm run check:types)
(cd web && npx playwright install webkit && npm run test:functional && npm run test:a11y)
```

For the complete browser suite, run `npm run test:e2e` from `web/` on Linux
with the WebKit version in the lockfile. This includes comparison with the
committed Linux screenshots.

**Integration tests truncate tables.** Follow the
[disposable test setup](AGENTS.md#local-development-and-verification)
before running them. Keep the development database and broker separate.

For REST contract changes, edit [the OpenAPI schema](api/openapi.yaml)
and run `make generate`. Review the generated Go and TypeScript files
together. The [sync protocol](docs/diagrams/003-offline-sync.md) also
has dedicated Go and TypeScript decoders.
