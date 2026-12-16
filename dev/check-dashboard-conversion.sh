#!/usr/bin/env bash
# Checks the classic <-> v2 dashboard converter (src/assistant/dashboardJson.ts)
# against a Grafana's own conversion: every dashboard is fetched in both
# formats (/api/dashboards and the v2beta1 dashboard API) and must convert to
# exactly what Grafana returns, in both directions.
#   dev/check-dashboard-conversion.sh [grafana-url] [user:password]
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
url="${1:-http://127.0.0.1:3000}"
auth="${2:-admin:admin}"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
mkdir -p "$work/v1" "$work/v2"
curl -fsS -u "$auth" "$url/api/datasources" > "$work/datasources.json"
for uid in $(curl -fsS -u "$auth" "$url/api/search?type=dash-db&limit=5000" | jq -r '.[].uid'); do
  curl -fsS -u "$auth" "$url/api/dashboards/uid/$uid" | jq '.dashboard' > "$work/v1/$uid.json"
  curl -fsS -u "$auth" "$url/apis/dashboard.grafana.app/v2beta1/namespaces/default/dashboards/$uid" | jq '.spec' > "$work/v2/$uid.json"
done
(cd "$root" && npx tsc src/assistant/dashboardJson.ts --outDir "$work/js" --module commonjs --target es2020 --skipLibCheck)
cp "$root/dev/compare-dashboards.cjs" "$work/js/"
node "$work/js/compare-dashboards.cjs" "$work"
