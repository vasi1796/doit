FROM golang:1.26-alpine AS builder
WORKDIR /src
COPY go.mod main.go ./
COPY cmd/worker/main.go ./cmd/worker/
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /bin/webhook . && \
    CGO_ENABLED=0 go build -ldflags="-s -w" -o /bin/worker ./cmd/worker && \
    mkdir -p /run/deploy && chown 1000 /run/deploy

FROM scratch AS receiver
COPY --from=builder --chown=1000:1000 /run/deploy /run/deploy
COPY --from=builder /bin/webhook /webhook
USER 1000:1000
ENTRYPOINT ["/webhook"]

# Run as UID 1000 to match the host user so Git doesn't create
# root-owned files. Added to GID 999 (ping group, reused for docker
# socket access since the host docker socket is GID 999).
FROM docker:27-cli AS worker
RUN apk add --no-cache git \
    && adduser -u 1000 -G ping -D deployer \
    && mkdir -p /run/deploy && chown deployer /run/deploy
COPY --from=builder /bin/worker /usr/local/bin/deploy-worker
USER deployer
ENTRYPOINT ["deploy-worker"]
