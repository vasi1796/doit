#!/usr/bin/env bash
# Inspect the effective Compose model without starting a privileged worker.
set -euo pipefail
cd "$(dirname "$0")/.."

render_stack() {
    DEPLOY_WEBHOOK_SECRET="$1" docker compose --env-file .env.example \
        -f docker-compose.yml config --no-env-resolution --format json
}

render_stack "" | jq -e '
    .services["deploy-worker"].environment.DEPLOY_ENABLED != "true" and
    .services.deployer.environment.DEPLOY_WEBHOOK_SECRET == ""
' >/dev/null || { echo "Expected auto-deploy to be disabled" >&2; exit 1; }

render_stack synthetic | jq -e '
    def members($network):
        [to_entries[] | select(.value.networks | has($network)) | .key] | sort;
    .networks.webhook.internal and
    (.services | (
        .deployer.build.target == "receiver" and
        .deployer.read_only and
        (.deployer.volumes | length == 1) and
        (.deployer.volumes[0] | .source == "deploy_requests" and .read_only) and
        .deployer.environment.DEPLOY_WEBHOOK_SECRET == "synthetic" and
        .["deploy-worker"].environment.DEPLOY_ENABLED == "true" and
        .["deploy-worker"].init and
        (.["deploy-worker"].networks | keys == ["deployment"]) and
        (.deployer.networks | keys == ["webhook"]) and
        (.["deploy-worker"].ports // [] | length == 0) and
        members("deployment") == ["deploy-worker"] and
        members("webhook") == ["caddy","deployer"] and
        members("edge") == ["caddy","doit-api"] and
        .caddy.cap_drop == ["ALL"] and .caddy.cap_add == ["NET_BIND_SERVICE"] and
        (.caddy.networks | has("doit") | not) and
        all(to_entries[]; (.value.env_file == null) and
            (.key == "deployer" or (.value.environment.DEPLOY_WEBHOOK_SECRET == null)) and
            (.key == "deployer" or .key == "deploy-worker" or
                all(.value.volumes[]?; .source != "deploy_requests")) and
            (.key == "deploy-worker" or all(.value.volumes[]?;
                .source != "/var/run/docker.sock" and .target != "/repo"))) and
        all(.deployer, .["doit-api"], .worker, .["worker-recurring"], .["worker-reminder"];
            .read_only and .cap_drop == ["ALL"] and
            (.security_opt | index("no-new-privileges:true") != null)) and
        all(.worker, .["worker-recurring"], .["worker-reminder"];
            .environment.JWT_SECRET == null and .environment.GOOGLE_CLIENT_SECRET == null)
    ))
' >/dev/null || { echo "Unexpected deployment access or credentials" >&2; exit 1; }
echo "Deployment isolation checks passed"
