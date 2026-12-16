#!/usr/bin/env bash
# Build the release zip: frontend (production build) + backends for every
# platform, in a top-level grafana-assistant-app/ folder as Grafana expects.
#   scripts/build-release.sh <out-dir>
set -euo pipefail
out="${1:?output dir}"
root=$(cd "$(dirname "$0")/.." && pwd); cd "$root"
version=$(node -p "require('./package.json').version")

npm run build
for target in linux/amd64 linux/arm64 linux/arm darwin/amd64 darwin/arm64 windows/amd64; do
  os="${target%/*}"; arch="${target#*/}"; ext=""; [ "$os" = windows ] && ext=".exe"
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -trimpath -ldflags "-w -s" \
    -o "dist/gpx_assistant_${os}_${arch}${ext}" ./pkg
done

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cp -r dist "$work/grafana-assistant-app"
find "$work/grafana-assistant-app" -name '*.map' -delete
mkdir -p "$out"; out_abs=$(cd "$out" && pwd)
zip_name="grafana-assistant-app-${version}.zip"
(cd "$work" && zip -qr "$out_abs/$zip_name" grafana-assistant-app)
(cd "$out_abs" && sha256sum "$zip_name" > "$zip_name.sha256")
cat "$out_abs/$zip_name.sha256"
