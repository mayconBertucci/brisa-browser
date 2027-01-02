#!/bin/sh
# Verify the generated browser decoder and its integration entry point before Render starts.
set -eu
test -s vendor/avbridge/avbridge.js
test -s vendor/libav/avbridge/libav-avbridge.mjs
test -s vendor/libav/avbridge/libav-6.8.8.0-avbridge.wasm.mjs
test -s vendor/libav/avbridge/libav-6.8.8.0-avbridge.wasm.wasm
node --check src/legacy-decoder.js
