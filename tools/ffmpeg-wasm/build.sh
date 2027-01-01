#!/usr/bin/env bash
set -euo pipefail

# Run inside Ubuntu/WSL2 with Emscripten activated (emsdk_env.sh).
ROOT="$(cd "$(dirname "\${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="\${BRISA_LIBAV_WORKDIR:-$ROOT/.build/libav.js}"
OUT="$ROOT/src/vendor/mpeg4-decoder"

command -v git >/dev/null || { echo "git is required" >&2; exit 1; }
command -v make >/dev/null || { echo "make is required" >&2; exit 1; }
command -v node >/dev/null || { echo "Node.js is required" >&2; exit 1; }
command -v emcc >/dev/null || { echo "Emscripten is not active (emcc not found)" >&2; exit 1; }

if [ ! -d "$WORK/.git" ]; then
  mkdir -p "$(dirname "$WORK")"
  git clone --depth 1 https://github.com/Yahweasel/libav.js.git "$WORK"
else
  git -C "$WORK" pull --ff-only
fi

cd "$WORK/config"
./mkconfig.js brisa-mpeg4part2 '[ "swscale", "demuxer-mov", "parser-mpeg4video", "decoder-mpeg4", "parser-aac", "decoder-aac" ]'

cd "$WORK"
make build-brisa-mpeg4part2

mkdir -p "$OUT"
shopt -s nullglob
artifacts=( "$WORK"/dist/*brisa-mpeg4part2* "$WORK"/dist/sources )
if [ "\${#artifacts[@]}" -eq 0 ]; then
  echo "Build finished but no brisa-mpeg4part2 artifacts were found in dist/." >&2
  echo "Inspect the libav.js build output before copying anything." >&2
  exit 2
fi

for artifact in "\${artifacts[@]}"; do
  cp -R "$artifact" "$OUT/"
done

echo "Build artifacts copied to: $OUT"
echo "Do not commit generated files until names and license bundle are checked."
