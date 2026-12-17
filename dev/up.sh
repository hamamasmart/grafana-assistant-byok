#!/usr/bin/env bash
# Local Grafana 13.4 for developing the assistant (no AWS needed).
#   OPENROUTER_API_KEY=sk-or-... dev/up.sh
# Then: `npm run dev` (frontend rebuilds on save; reload the browser),
# dev/backend.sh after Go changes.
# Grafana: http://127.0.0.1:3000 (admin / $GRAFANA_DEV_PASSWORD, default admin-dev).
set -euo pipefail
root=$(git rev-parse --show-toplevel)
plugin="$root"
name=grafana-assistant-dev
url=http://127.0.0.1:3000
pw="${GRAFANA_DEV_PASSWORD:-admin-dev}"
: "${OPENROUTER_API_KEY:?set OPENROUTER_API_KEY}"
model="${ASSISTANT_MODEL:-deepseek/deepseek-v4.1-flash-1214}"

# The Grafana LLM app (Grafana MCP tools), from the hamamasmart fork's release:
# tools limited to the signed-in user's permissions.
llm_app="${LLM_APP:-grafana-llm-app@1.3.0@https://github.com/hamamasmart/grafana-llm-app/releases/download/v1.3.0-hamama.1/grafana-llm-app-1.3.0-hamama.1.zip}"

# Our plugin: one development build + the backend.
(cd "$plugin" && { [ -d node_modules ] || npm ci --no-audit --no-fund; } \
  && npx webpack -c ./.config/webpack/webpack.config.ts --env development >/dev/null \
  && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o dist/gpx_assistant_linux_amd64 ./pkg)

docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -p 127.0.0.1:3000:3000 \
  -v "$plugin/dist:/var/lib/grafana/plugins/grafana-assistant-app:ro" \
  -e GF_PLUGINS_PREINSTALL_SYNC="$llm_app" \
  -e GF_DEFAULT_APP_MODE=development -e GF_SECURITY_ADMIN_PASSWORD="$pw" -e GF_SERVER_ROOT_URL="$url/" \
  -e GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=grafana-llm-app,grafana-assistant-app \
  -e GF_PLUGINS_DISABLE_PLUGINS=grafana-assistantonboarding-app \
  -e GF_PLUGINS_PLUGIN_ADMIN_ENABLED=false -e GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false \
  -e GF_AUTH_MANAGED_SERVICE_ACCOUNTS_ENABLED=true -e GF_FEATURE_TOGGLES_ENABLE=externalServiceAccounts,grafana.extensionSidebarFloating \
  grafana/grafana:13.4.0 >/dev/null
for _ in $(seq 1 90); do curl -sf "$url/api/health" >/dev/null && break; sleep 2; done

api() { curl -fsS -u "admin:$pw" -X "$1" -H 'Content-Type: application/json' "$url$2" --data-binary @-; }
# LLM app: Grafana MCP tools (patched to the user's permissions).
jq -n --arg key "$OPENROUTER_API_KEY" --arg m "$model" '{enabled:true,pinned:true,jsonData:{provider:"custom",openAI:{url:"https://openrouter.ai/api"},models:{default:"base",mapping:{base:$m,large:$m}},mcp:{disabled:false,enforceUserPermissions:true}},secureJsonData:{openAIKey:$key}}' \
  | api POST /api/plugins/grafana-llm-app/settings >/dev/null
# Our assistant: models and key.
jq -n --arg key "$OPENROUTER_API_KEY" --arg m "$model" '{enabled:true,pinned:true,jsonData:{models:[{id:$m,label:$m,reasoning:true}],defaultModel:$m,defaultEffort:"low"},secureJsonData:{apiKey:$key}}' \
  | api POST /api/plugins/grafana-assistant-app/settings >/dev/null
echo "Grafana dev: $url  (user admin; password from GRAFANA_DEV_PASSWORD, default admin-dev)"
