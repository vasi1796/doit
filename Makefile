.PHONY: build run test test-verbose test-integration test-fullstack lint migrate rebuild-projections worker-reminder docker-up docker-down backup-db fmt fmt-check vet help web-install web-dev web-build web-test web-lint docker-logs generate

# Default target
help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-24s\033[0m %s\n", $$1, $$2}'

# ---------------------------------------------------------------------------
# Go (api/)
# ---------------------------------------------------------------------------

build: ## Build the API binary
	cd api && go build -o bin/api ./cmd/api

run: ## Run the API locally
	cd api && go run ./cmd/api

test: ## Run all Go tests
	cd api && go test ./... -race -count=1

test-verbose: ## Run all Go tests with verbose output
	cd api && go test ./... -race -count=1 -v

# Check both targets before a database-only package can truncate any tables.
.PHONY: check-integration-env
check-integration-env:
	$(if $(strip $(value TEST_DATABASE_URL)),,$(error Set TEST_DATABASE_URL to a disposable PostgreSQL database))
	$(if $(strip $(value TEST_RABBITMQ_URL)),,$(error Set TEST_RABBITMQ_URL to a disposable RabbitMQ instance))

test-integration: check-integration-env ## Run all integration tests with disposable PostgreSQL and RabbitMQ
	cd api && go test -tags integration ./... -race -count=1 -p=1 -v

test-fullstack: check-integration-env ## Run the full-stack package with disposable PostgreSQL and RabbitMQ
	cd api && go test -tags integration ./internal/integration/ -race -count=1 -v

lint: ## Run golangci-lint
	cd api && golangci-lint run ./...

fmt: ## Format Go source files
	gofmt -s -w api deploy

fmt-check: ## Check Go formatting without changing files
	@files=$$(gofmt -s -l api deploy) || exit 1; \
	if [ -n "$$files" ]; then \
		printf 'Run make fmt to format these files\n%s\n' "$$files"; \
		exit 1; \
	fi

vet: ## Run go vet
	cd api && go vet ./...

# ---------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------

migrate: ## Run database migrations (up)
	cd api && go run ./cmd/migrate up

rebuild-projections: ## Rebuild all read-model projections from the event store
	cd api && go run ./cmd/rebuild

worker-reminder: ## Run the due-date reminder worker
	cd api && go run ./cmd/worker-reminder

# ---------------------------------------------------------------------------
# Docker
# ---------------------------------------------------------------------------

docker-up: ## Start all services
	docker compose up -d --build

docker-down: ## Stop all services
	docker compose down

docker-logs: ## Tail logs from all containers
	docker compose logs -f

# ---------------------------------------------------------------------------
# Backup
# ---------------------------------------------------------------------------

backup-db: ## Run a manual database backup
	./scripts/backup.sh

# ---------------------------------------------------------------------------
# Frontend (web/)
# ---------------------------------------------------------------------------

web-install: ## Install frontend dependencies
	cd web && npm ci

web-dev: ## Start frontend dev server
	cd web && npm run dev

web-build: ## Build frontend for production
	cd web && npm run build

web-test: ## Run frontend tests
	cd web && npm test

web-lint: ## Run frontend linter
	cd web && npm run lint

# ---------------------------------------------------------------------------
# Code Generation
# ---------------------------------------------------------------------------

generate: ## Regenerate Go + TypeScript types from OpenAPI spec
	cd api && ~/go/bin/oapi-codegen --config oapi-codegen.yaml openapi.yaml
	cd web && npx openapi-typescript ../api/openapi.yaml -o src/api/types.gen.ts
