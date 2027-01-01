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
test -f "$PACKAGE/scripts/build-libav.sh"

rm -rf "$DEST"
mkdir -p "$DEST/libav"
cp -R "$PACKAGE/vendor/libav/avbridge" "$DEST/libav/"
cp -R "$PACKAGE/vendor/libav/webcodecs" "$DEST/libav/"
cp "$PACKAGE/LICENSE" "$DEST/"
cp "$PACKAGE/NOTICE.md" "$DEST/"
cp "$PACKAGE/THIRD_PARTY_LICENSES.md" "$DEST/"
cp "$PACKAGE/vendor/libav/README.md" "$DEST/libav/"
mkdir -p "$DEST/scripts"
cp "$PACKAGE/scripts/build-libav.sh" "$DEST/scripts/"

echo "Prepared avbridge ${VERSION} LibAV assets and LGPL notices."
