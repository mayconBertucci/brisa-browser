#!/bin/sh
# Build the browser playback adapter from the pinned upstream AVBridge release.
# The resulting ESM bundle is served same-origin; the custom libav.js WASM
# variant remains in /libav/avbridge and is loaded lazily by AVBridge.
set -eu
ROOT="$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT HUP INT TERM
npm install --prefix "$TMP" --no-audit --no-fund --ignore-scripts avbridge@2.14.0 esbuild@0.27.2
mkdir -p "$ROOT/vendor/avbridge"
"$TMP/node_modules/.bin/esbuild" "$TMP/node_modules/avbridge/dist/index.js" \
  --bundle --format=esm --platform=browser --target=es2022 \
  --legal-comments=external --outfile="$ROOT/vendor/avbridge/avbridge.js"
test -s "$ROOT/vendor/avbridge/avbridge.js"
