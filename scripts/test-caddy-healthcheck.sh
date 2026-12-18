#!/usr/bin/env bash
# Exercise the Compose probe without loading .env or starting the application.
set -euo pipefail
cd "$(dirname "$0")/.."

caddy=$(docker compose --env-file /dev/null -f docker-compose.yml config \
    --no-interpolate --no-env-resolution --format json | jq -e '.services.caddy')
jq -e '.init == true and all(.ports[]; .target != 8081)' <<<"$caddy" >/dev/null ||
    { echo "Expected init and unpublished port 8081" >&2; exit 1; }
jq -e '.healthcheck.test | .[0:2] == ["CMD", "wget"] and .[-1] == "http://127.0.0.1:8081/livez"' \
    <<<"$caddy" >/dev/null || { echo "Expected a loopback HTTP probe" >&2; exit 1; }

probe=()
while IFS= read -r arg; do
    probe+=("$arg")
done < <(jq -r '.healthcheck.test[1:][]' <<<"$caddy")

id=$(docker run -d --rm --network none --init \
    --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges:true \
    -e DOMAIN=app.example.test -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" \
    "$(jq -r '.image' <<<"$caddy")")
trap 'docker stop -t 2 "$id" >/dev/null' EXIT

docker exec -i "$id" sh -es -- "${probe[@]}" <<'SH'
set -o pipefail
# Wait for the public listener, then require every probe to succeed.
for i in $(seq 1 50); do
    netstat -lnt | grep -q ':80 ' && break
    sleep 0.1
done
listeners=$(netstat -lnt | awk '$4 ~ /:8081$/ {print $4}')
[ "$listeners" = 127.0.0.1:8081 ] || { echo "Unexpected listeners: $listeners" >&2; exit 1; }

# wget follows redirects, so check the first response independently.
status=$(wget -S --spider http://127.0.0.1:8081/livez 2>&1 | awk '/HTTP\// {print $2}')
[ "$status" = 200 ] || { echo "Expected a direct 200, got $status" >&2; exit 1; }
for i in $(seq 1 100); do "$@"; done
ps -o pid,ppid,stat,comm | awk '$3 ~ /^Z/ {print; failed=1} END {exit failed}'
echo "100 successful probes, no zombies"
SH
