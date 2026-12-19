#!/usr/bin/env bash
# Runs every assistant tool against each supported Grafana version (no model
# needed): starts grafana/grafana:<version> with the plugin's development
# build and the Grafana LLM app, adds sample data (TestData data source,
# dashboard, alert rule, contact point, silence), then dev/compat-test.mjs
# calls each tool through the dev-only window.__assistantTools hook and checks
# the result and that nothing was saved.
#
#   dev/compat-test.sh                 # the versions in VERSIONS below
#   dev/compat-test.sh 13.5.0          # a new Grafana version
#   SUBPATH=1 dev/compat-test.sh       # Grafana served under /grafana/ (reverse proxy setups)
#   COMPAT_PORT=3110 dev/compat-test.sh  # if port 3100 is taken
#
# Run it before raising grafanaDependency or after upgrading Grafana; see
# docs/compatibility.md for what to do when a check fails.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
if [ $# -gt 0 ]; then VERSIONS=("$@"); else VERSIONS=(13.2.8 13.3.3 13.4.0); fi
LLM_APP_URL="https://github.com/hamamasmart/grafana-llm-app/releases/download/v1.3.0-hamama.2/grafana-llm-app-1.3.0-hamama.2.zip"
cache="$root/dev/.cache"
port="${COMPAT_PORT:-3100}"
name="grafana-assistant-compat-${port}"
sub="${SUBPATH:+/grafana}"
url="http://127.0.0.1:${port}${sub}"

# Development build (exposes window.__assistantTools) + backend.
(cd "$root" && npx webpack -c ./.config/webpack/webpack.config.ts --env development >/dev/null \
  && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o dist/gpx_assistant_linux_amd64 ./pkg)
if [ ! -d "$cache/grafana-llm-app" ]; then
  mkdir -p "$cache"
  curl -fsSL -o "$cache/llm.zip" "$LLM_APP_URL"
  (cd "$cache" && unzip -q -o llm.zip && rm llm.zip)
fi

api() { curl -fsS -u admin:admin -H 'Content-Type: application/json' -H 'X-Disable-Provenance: true' -X "$1" "$url$2" ${3:+--data-binary "$3"}; }

status=0
for v in "${VERSIONS[@]}"; do
  echo "=== Grafana $v"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" -p "127.0.0.1:${port}:3000" \
    -v "$root/dist:/var/lib/grafana/plugins/grafana-assistant-app:ro" \
    -v "$cache/grafana-llm-app:/var/lib/grafana/plugins/grafana-llm-app:ro" \
    -e GF_SECURITY_ADMIN_PASSWORD=admin -e GF_DEFAULT_APP_MODE=development \
    -e GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS=grafana-llm-app,grafana-assistant-app \
    -e GF_PLUGINS_PREINSTALL_DISABLED=true -e GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES=false \
    ${SUBPATH:+-e GF_SERVER_ROOT_URL=http://127.0.0.1:${port}/grafana/ -e GF_SERVER_SERVE_FROM_SUB_PATH=true} \
    "grafana/grafana:$v" >/dev/null
  for _ in $(seq 1 90); do curl -sf "$url/api/health" >/dev/null && break; sleep 2; done
  api POST /api/plugins/grafana-assistant-app/settings '{"enabled":true,"pinned":true}' >/dev/null
  api POST /api/plugins/grafana-llm-app/settings '{"enabled":true}' >/dev/null || true
  ds=$(api POST /api/datasources '{"name":"TestData","type":"grafana-testdata-datasource","access":"proxy"}' | jq -r '.datasource.uid')
  folder=$(api POST /api/folders '{"title":"Compat"}' | jq -r '.uid')
  dash=$(api POST /api/dashboards/db "{\"overwrite\":true,\"dashboard\":{\"uid\":\"compat\",\"title\":\"Compat\",\"time\":{\"from\":\"now-1h\",\"to\":\"now\"},\"panels\":[{\"id\":1,\"type\":\"timeseries\",\"title\":\"Walk\",\"gridPos\":{\"x\":0,\"y\":0,\"w\":12,\"h\":8},\"datasource\":{\"type\":\"grafana-testdata-datasource\",\"uid\":\"$ds\"},\"targets\":[{\"refId\":\"A\",\"scenarioId\":\"random_walk\"}]}]}}" | jq -r '.uid')
  rule=$(api POST /api/v1/provisioning/alert-rules "{\"title\":\"Compat rule\",\"ruleGroup\":\"g1\",\"folderUID\":\"$folder\",\"condition\":\"C\",\"for\":\"0s\",\"noDataState\":\"NoData\",\"execErrState\":\"Error\",\"data\":[{\"refId\":\"A\",\"datasourceUid\":\"$ds\",\"relativeTimeRange\":{\"from\":600,\"to\":0},\"model\":{\"refId\":\"A\",\"scenarioId\":\"random_walk\"}},{\"refId\":\"B\",\"datasourceUid\":\"__expr__\",\"model\":{\"refId\":\"B\",\"type\":\"reduce\",\"expression\":\"A\",\"reducer\":\"last\"}},{\"refId\":\"C\",\"datasourceUid\":\"__expr__\",\"model\":{\"refId\":\"C\",\"type\":\"threshold\",\"expression\":\"B\",\"conditions\":[{\"evaluator\":{\"type\":\"gt\",\"params\":[100]}}]}}]}" | jq -r '.uid')
  provisioned=$(curl -fsS -u admin:admin -H 'Content-Type: application/json' -X POST "$url/api/v1/provisioning/alert-rules" --data-binary "{\"title\":\"Compat provisioned\",\"ruleGroup\":\"g2\",\"folderUID\":\"$folder\",\"condition\":\"C\",\"for\":\"0s\",\"noDataState\":\"NoData\",\"execErrState\":\"Error\",\"data\":[{\"refId\":\"A\",\"datasourceUid\":\"$ds\",\"relativeTimeRange\":{\"from\":600,\"to\":0},\"model\":{\"refId\":\"A\",\"scenarioId\":\"random_walk\"}},{\"refId\":\"C\",\"datasourceUid\":\"__expr__\",\"model\":{\"refId\":\"C\",\"type\":\"threshold\",\"expression\":\"A\",\"conditions\":[{\"evaluator\":{\"type\":\"gt\",\"params\":[100]}}]}}]}" | jq -r '.uid')
  api POST /api/v1/provisioning/contact-points '{"name":"Compat webhook","type":"webhook","settings":{"url":"http://127.0.0.1:9/compat"}}' >/dev/null
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ); later=$(date -u -d '+2 hours' +%Y-%m-%dT%H:%M:%SZ)
  silence=$(api POST /api/alertmanager/grafana/api/v2/silences "{\"matchers\":[{\"name\":\"alertname\",\"value\":\"Compat rule\",\"isRegex\":false,\"isEqual\":true}],\"startsAt\":\"$now\",\"endsAt\":\"$later\",\"createdBy\":\"compat\",\"comment\":\"compat\"}" | jq -r '.silenceID')
  if ! (cd "$root" && GRAFANA_URL="$url" SUBPATH_PREFIX="$sub" node dev/compat-test.mjs "$v" "$ds" "$dash" "$rule" "$silence" "$provisioned"); then
    status=1
  fi
  docker rm -f "$name" >/dev/null
done
exit $status
