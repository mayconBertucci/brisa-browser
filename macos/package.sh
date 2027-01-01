#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(sed -nE 's/^version = "([0-9]+\.[0-9]+\.[0-9]+)"$/\1/p' Cargo.toml)
if [[ -z "$version" ]]; then printf '%s\n' 'Versão inválida no Cargo.toml.' >&2; exit 1; fi
work=$(mktemp -d "${TMPDIR:-/tmp}/brisa-macos.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
app="$work/image/Brisa.app"
resources="$app/Contents/Resources"
mkdir -p "$resources/translation" "$app/Contents/MacOS" "$work/Brisa.iconset" target/distribution

download_filter() {
    local list="$1"
    local destination="$2"
    local temporary="$destination.part"

    # Prefer the canonical EasyList endpoint, then its official GitHub Pages
    # mirror. A failed/partial response is never accepted as a filter list.
    for url in \
        "https://easylist.to/easylist/$list.txt" \
        "https://raw.githubusercontent.com/easylist/easylist/gh-pages/$list.txt"; do
        rm -f "$temporary"
        if curl --fail --silent --show-error --location --proto '=https' \
            --retry 3 --retry-all-errors --retry-delay 2 --max-time 90 \
            "$url" -o "$temporary" && [[ -s "$temporary" ]] && grep -q '^!' "$temporary"; then
            mv "$temporary" "$destination"
            return 0
        fi
        printf 'Aviso: falha ao obter %s por %s; tentando a próxima origem.\\n' "$list" "$url" >&2
    done

    rm -f "$temporary"
    printf 'Erro: não foi possível obter uma lista válida: %s\\n' "$list" >&2
    return 1
}

for list in easylist easyprivacy; do
    if [[ -s "assets/$list.txt" ]]; then
        cp "assets/$list.txt" "$work/$list.txt"
    else
        download_filter "$list" "$work/$list.txt"
    fi
done
cargo run --release --locked --features macos-rules --bin brisa-mac-rules -- \
    "$resources/webkit-rules.json" "$work/easylist.txt" "$work/easyprivacy.txt"

cp src/player.html src/player-bootstrap.js src/play-icon.png src/player.css src/player-logos.js src/player.js src/party.js src/pwa.js src/center.css src/translate-document.js "$resources/"
cp vendor/hls.js/hls.min.js "$resources/hls.js"
cp vendor/mpegts.js/mpegts.js "$resources/mpegts.js"
cp vendor/dash.js/dash.mediaplayer.min.js "$resources/dash.js"
sed 's/Ctrl/⌘/g' src/home.html > "$resources/home.html"
cp src/translate.mjs src/translation-worker.mjs src/translation-models.json "$resources/translation/"
cp src/translation-package-lock.json "$resources/translation/package-lock.json"
cp src/translation-package.json "$resources/translation/package.json"
(
    cd "$resources/translation"
    npm ci --ignore-scripts --no-audit --no-fund
)

cp macos/Info.plist "$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" "$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $version" "$app/Contents/Info.plist"
for key in CFBundleShortVersionString CFBundleVersion; do
    test "$(/usr/libexec/PlistBuddy -c "Print :$key" "$app/Contents/Info.plist")" = "$version"
done
for size in 16 32 128 256 512; do
    sips -z "$size" "$size" docs/brisa.png --out "$work/Brisa.iconset/icon_${size}x${size}.png" >/dev/null
    twice=$((size * 2))
    sips -z "$twice" "$twice" docs/brisa.png --out "$work/Brisa.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/Brisa.iconset" -o "$resources/Brisa.icns"
mkdir -p "$resources/Licencas"
cp installer/TERCEIROS.md installer/LICENCAS-TRADUCAO-MARKDOWN.txt "$resources/Licencas/"
cp vendor/hls.js/LICENSE "$resources/Licencas/hls.js-LICENSE.txt"
cp vendor/mpegts.js/LICENSE "$resources/Licencas/mpegts.js-LICENSE.txt"
cp vendor/dash.js/LICENSE.md "$resources/Licencas/dash.js-LICENSE.md"
cp vendor/dash.js/THIRD-PARTY.txt "$resources/Licencas/dash.js-THIRD-PARTY.txt"
cp vendor/windows-webview/license-apache-2.0 "$resources/Licencas/Apache-2.0.txt"

for arch in arm64 x86_64; do
    xcrun swiftc -swift-version 5 -parse-as-library -O -target "$arch-apple-macos12.1" -framework AppKit -framework WebKit -framework AuthenticationServices \
      -framework NaturalLanguage -framework Network -o "$work/Brisa-$arch" macos/main.swift macos/Browser.swift macos/Translation.swift macos/PlayerTransport.swift
done
xcrun lipo -create "$work/Brisa-arm64" "$work/Brisa-x86_64" -output "$app/Contents/MacOS/Brisa"
xcrun lipo "$app/Contents/MacOS/Brisa" -verify_arch arm64 x86_64
codesign --force --sign - "$app"
codesign --verify --strict "$app"
"$app/Contents/MacOS/Brisa" --smoke-test

ln -s /Applications "$work/image/Applications"
distribution="target/distribution/Brisa-$version-macOS.dmg"
hdiutil create -quiet -ov -format UDZO -volname Brisa -srcfolder "$work/image" "$distribution"
hdiutil verify "$distribution"
cp "$distribution" target/distribution/Brisa-macOS.dmg
(cd target/distribution && shasum -a 256 "Brisa-$version-macOS.dmg" Brisa-macOS.dmg > SHA256SUMS-macOS.txt)
