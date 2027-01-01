#!/bin/sh
set -eu

VERSION="2.14.0"
TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT

npm pack "avbridge@${VERSION}" --pack-destination "$TEMP_DIR" >/dev/null
tar -xzf "$TEMP_DIR/avbridge-${VERSION}.tgz" -C "$TEMP_DIR"

PACKAGE="$TEMP_DIR/package"
DEST="vendor/avbridge"
test -d "$PACKAGE/vendor/libav/avbridge"
test -d "$PACKAGE/vendor/libav/webcodecs"
test -f "$PACKAGE/LICENSE"
test -f "$PACKAGE/NOTICE.md"
test -f "$PACKAGE/THIRD_PARTY_LICENSES.md"
test -f "$PACKAGE/vendor/libav/README.md"

rm -rf "$DEST"
mkdir -p "$DEST/libav" "$DEST/scripts"
cp -R "$PACKAGE/vendor/libav/avbridge" "$DEST/libav/"
cp -R "$PACKAGE/vendor/libav/webcodecs" "$DEST/libav/"
cp "$PACKAGE/LICENSE" "$DEST/"
cp "$PACKAGE/NOTICE.md" "$DEST/"
cp "$PACKAGE/THIRD_PARTY_LICENSES.md" "$DEST/"
cp "$PACKAGE/vendor/libav/README.md" "$DEST/libav/"

# The npm package intentionally excludes scripts/ from its published files.
# Fetch the matching, version-tagged LGPL rebuild script from upstream.
curl -fsSL "https://raw.githubusercontent.com/keishi/avbridge/v${VERSION}/scripts/build-libav.sh" \
  -o "$DEST/scripts/build-libav.sh"
test -s "$DEST/scripts/build-libav.sh"

echo "Prepared avbridge ${VERSION} LibAV assets, LGPL notices and rebuild script."
