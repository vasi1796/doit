# DoIt — Deployment Guide

Deploy DoIt using Docker Compose with Caddy for automatic TLS.

---

## 1. Prerequisites

- **Linux server** with Docker Engine 24+ and Docker Compose v2
- **A domain** pointed to your server's public IP
- **Ports 80 and 443** forwarded to the server
- **Google Cloud project** with OAuth 2.0 credentials (for authentication)

---

## 2. Locate or Create the Checkout

Run the commands in this guide from the repository root on the Docker host.

### Find an existing installation

Find the directory mounted at `/repo` in the private deployment worker.
For an installation that predates the split, check the original deployer.

```bash
repo=$(docker inspect --type container --format '{{range .Mounts}}{{if eq .Destination "/repo"}}{{.Source}}{{end}}{{end}}' doit-deploy-worker 2>/dev/null ||
       docker inspect --type container --format '{{range .Mounts}}{{if eq .Destination "/repo"}}{{.Source}}{{end}}{{end}}' doit-deployer)
test -n "$repo" && test -f "$repo/docker-compose.yml" && cd "$repo" && pwd
```

If this prints no path, locate the original checkout before continuing.
Use the directory containing the deployed `docker-compose.yml` and `.env`.

### Clone and configure a new installation

Choose a directory you can write to. This example uses `$HOME/doit`.

```bash
git clone https://github.com/vasi1796/doit.git "$HOME/doit"
cd "$HOME/doit"
cp .env.example .env
```

Edit `.env` with your values. At minimum, set:

- `DOMAIN=yourdomain.com`
- `POSTGRES_PASSWORD` (strong password)
- `RABBITMQ_PASSWORD` (strong password)
- `RABBITMQ_URL` with the same RabbitMQ credentials and the host `rabbitmq:5672`.
  The API reads this URL directly. The workers build theirs from
  `RABBITMQ_USER` and `RABBITMQ_PASSWORD`. Use URL-safe credentials.
- `JWT_SECRET` (see next section)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URL`
- `ALLOWED_EMAILS` (your Google email)
- `CORS_ORIGINS=https://yourdomain.com`
- `SECURE_COOKIES=true`
- `DEV_MODE=false`

Optional (for push notifications):
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`

Optional (for iCal feed):
- `ICAL_BASE_URL=https://yourdomain.com`

Optional (for auto-deploy on push to main):
- `DEPLOY_WEBHOOK_SECRET` (generate with `openssl rand -hex 32`)

Optional (event pipeline tuning; sensible defaults apply):
- `RABBITMQ_PUBLISH_TIMEOUT` — how long the outbox publisher waits for a broker
  confirmation before retrying the batch (default `5s`)
- `PROJECTION_RETRY_MAX` — projection attempts before an event is dead-lettered
  (default `5`)
- `PROJECTION_RETRY_DELAY` — wait between projection retries (default `2s`)

Optional (container log rotation; defaults apply):
- `LOG_MAX_SIZE` (default `20m`) and `LOG_MAX_FILE` (default `5`) — per-container
  json-file log caps applied to all long-running services

---

## 3. Generate Secrets

**JWT secret:**

```bash
openssl rand -base64 32
```

**VAPID keys** (for push notifications):

```bash
npx web-push generate-vapid-keys
```

---

## 4. Google OAuth Setup

1. Go to [Google Cloud Console](https://console.cloud.google.com/) > **APIs & Services > Credentials**.
2. Create an **OAuth 2.0 Client ID** (Web application).
3. Add authorized redirect URI: `https://yourdomain.com/auth/google/callback`
4. Copy Client ID and Client Secret into `.env`.

---

## 5. Deploy

```bash
chmod +x scripts/deploy.sh
./scripts/deploy.sh
```

Or manually:

```bash
docker compose up -d --build
```

Caddy automatically obtains a Let's Encrypt TLS certificate for your domain.

---

## 6. Verify

```bash
# Health check
curl -s https://yourdomain.com/healthz

# Check all services
docker compose ps

# Check Caddy TLS
docker compose logs caddy | grep -i "certificate"
```

---

## 7. Auto-Start on Reboot

All services use `restart: unless-stopped` — they restart automatically when Docker starts.

---

## 8. Backups

Start in the [existing installation](#find-an-existing-installation).

```bash
chmod +x scripts/backup.sh
sudo mkdir -p /var/backups/doit
sudo chown "$USER" /var/backups/doit

# Print the daily 03:00 entry with the absolute path to this checkout.
printf '0 3 * * * "%s/scripts/backup.sh" >> /var/backups/doit/backup.log 2>&1\n' "$(pwd -P)"
crontab -e
```

Add the printed line once, replacing any previous DoIt backup entry.
The cron entry runs as your user, so that user must own the backup directory
(hence the `chown`) and be in the `docker` group. Retention is configurable
via `BACKUP_RETAIN_DAILY` / `BACKUP_RETAIN_WEEKLY` (defaults: 7 daily +
4 weekly); set `BACKUP_S3_BUCKET` for off-VPS upload.

Only Postgres is backed up — it is the source of truth and everything else
can be rebuilt from it. Note the `caddy_data` volume (TLS certificates) is
not included: after a full-server restore, Caddy re-issues certificates,
which counts against the Let's Encrypt rate limit (50/week per domain).

---

## 9. Updates

First [find the existing installation](#find-an-existing-installation) on the
host. For a manual application update, run these commands from that checkout.

```bash
git pull --ff-only
docker compose rm -fsv web-build   # so the one-shot frontend build re-runs
docker compose up -d --build
```

The `web-build` container is a one-shot build step — without removing it
first, `up` considers it complete and Caddy keeps serving the previous
frontend from the shared volume. `scripts/deploy.sh` does both steps for you.

Database migrations run automatically on API startup.

---

## 10. Auto-Deploy via GitHub Webhook (optional)

Set `DEPLOY_WEBHOOK_SECRET` in `.env`, then configure GitHub:
1. Repo → Settings → Webhooks → Add webhook
2. URL: `https://yourdomain.com/deploy/webhook`
3. Secret: same value from `.env`
4. Content type: `application/json`
5. Events: Just the push event

The `deployer` receiver verifies the GitHub signature and ignores other
branches. For a signed push to `main`, it connects to a Unix socket shared
with `deploy-worker`. The worker reads no request data and has no HTTP
listener. HTTP 200 acknowledges a deployment request. If a deployment is
running, the worker schedules one follow-up. Further pushes share that
pending run because it fetches the latest `main` when it starts. The
receiver returns 503 if the worker is unavailable or the webhook secret
is empty.
An empty secret disables the worker listener as well.

Only the worker has the Docker socket and writable checkout. Treat the worker
and anyone who can change `main` as trusted host administrators. Protect the
branch and use read-only Git credentials. The checkout must be owned by UID
1000 and the Docker socket accessible to GID 999 with the supplied image.
The worker needs a clean tracked checkout on `main` that can fast-forward to
`origin/main`. It rebuilds `doit-api`, `web-build`, `worker`, `worker-recurring`
and `worker-reminder`, resets the one-shot web build and starts those five
services. `DEPLOY_TIMEOUT` bounds the job (default `30m`). Check
`docker compose logs deploy-worker` for completion before assuming success.

The worker uses the Compose project name `doit`. Use a checkout directory
named `doit` or set `COMPOSE_PROJECT_NAME=doit` in `.env` so host commands
target the same project.

### Enable queued deployments on an existing split installation

The webhook updates application services only. After the merge, wait for
the current deployment to finish and confirm the deployed checkout contains
the worker change. From that checkout, rebuild just the private worker.

```bash
docker compose up -d --build --no-deps deploy-worker
docker compose ps deploy-worker
```

The existing receiver is compatible. Older workers return HTTP 409 on
overlap. The pending signal is held in memory, so a restart can lose it.
After a restart or a rejected delivery, compare the deployed revision
with the latest `main` and redeliver the latest push in GitHub if needed.
Check the worker logs for completion as well as the Git revision, since
the checkout advances before the build finishes.

### Upgrade from the combined webhook

The old webhook updates application services only. To replace the privileged
receiver, use the [manual update](#9-updates) on the host once, including the
full Compose rebuild. Keep all data volumes. Expect brief downtime as Caddy
and the API change networks. The GitHub URL, secret and application data stay
the same. Apply future changes to infrastructure or either deployment service
from the host too.

Caddy keeps the existing TLS volumes and only the capability to bind low
ports. It shares networks with the API and the receiver. Database and broker
traffic stays on the backend network. The API and workers now get explicit
environment variables. Add future settings to the appropriate Compose service.

Verify the receiver has only the read-only request volume, check both health
endpoints and confirm the worker has no published ports.

```bash
docker inspect --format '{{range .Mounts}}{{.Destination}} rw={{.RW}}{{end}}' doit-deployer
docker compose ps deployer deploy-worker
curl -fsS https://yourdomain.com/healthz
curl -fsS https://yourdomain.com/deploy/healthz
```

If deployments fail, stop both deployment services with
`docker compose stop deployer deploy-worker`. Clear `DEPLOY_WEBHOOK_SECRET`
in `.env` and recreate both services with `docker compose up -d deploy-worker deployer`
to retain the health endpoint while using manual updates. The health endpoint
checks the receiver alone. A compromised receiver could still request repeated
rebuilds while auto-deploy is enabled.

### Apply Caddy changes after a webhook update

The webhook acknowledges the push before the pull finishes. In the
[deployed checkout](#find-an-existing-installation), run `git rev-parse HEAD`
and confirm it matches the expected commit on `main`. Then recreate only
Caddy. This briefly interrupts HTTPS traffic.

```bash
docker compose -p doit up -d --no-deps --force-recreate --pull never caddy
docker compose -p doit ps caddy
curl -fsS https://yourdomain.com/healthz
```

If the status is `starting`, repeat `docker compose -p doit ps caddy` after
30 seconds and confirm it shows `healthy`. Docker probes
`http://127.0.0.1:8081/livez` inside the
container. The public HTTPS `/healthz` request also checks the API and database.

---

## 11. Troubleshooting

### Let's Encrypt certificate errors
- Ports 80 and 443 must be accessible from the internet for the ACME challenge.
- Check logs: `docker compose logs caddy`
- Rate limits: 50 certs per registered domain per week.

### Safari PWA install
- Visit in Safari > Share > "Add to Home Screen"
- Must be served over HTTPS
- If missing, clear Safari cache and retry

### Containers crash-looping or refusing to start
- Check logs: `docker compose logs <service-name>`
- Common: missing `.env` values, wrong DB password, RabbitMQ not ready
- The API refuses to start without `ALLOWED_EMAILS` when `DEV_MODE=false`
- `docker compose` itself fails fast if `RABBITMQ_PASSWORD` is unset —
  every compose command needs a complete `.env`
- Reset: `docker compose down && docker compose up -d`

### Database issues
- Health check: `docker compose exec postgres pg_isready`
- Password persists in volume — must match first-run value
- Full reset: `docker compose down -v` (destroys data)

### Docker networking / iptables
- If external traffic reaches the server but not the containers, check:
  `sudo iptables -P FORWARD` — if it's `DROP`, set it to `ACCEPT`:
  `sudo iptables -P FORWARD ACCEPT`
- Make this persistent: `sudo apt install iptables-persistent && sudo netfilter-persistent save`

### RabbitMQ connection refused on startup
- Normal — RabbitMQ takes longer to start than the API. The broker client
  auto-reconnects with exponential backoff and workers have reconnection-aware
  consume loops, so transient RabbitMQ outages are handled automatically.
  Check with `docker compose logs doit-api`
