#!/usr/bin/env python3
"""Validate the Brisa Play PWA manifest, install icons and service-worker scope."""
from __future__ import annotations

import json
import struct
import zlib
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / "src/manifest.webmanifest").read_text(encoding="utf-8"))
server = (ROOT / "party/server.mjs").read_text(encoding="utf-8")
service_worker = (ROOT / "src/sw.js").read_text(encoding="utf-8")
pwa = (ROOT / "src/pwa.js").read_text(encoding="utf-8")
html = (ROOT / "src/player.html").read_text(encoding="utf-8")

scope = manifest.get("scope", "/")
start_url = manifest.get("start_url", "/")
if not start_url.startswith(scope):
    raise SystemExit(f"start_url {start_url!r} is outside manifest scope {scope!r}")
if manifest.get("display") not in {"standalone", "fullscreen", "minimal-ui"}:
    raise SystemExit("Manifest display mode is not installable")

icons = manifest.get("icons", [])
required_pngs = {"192x192", "512x512"}
png_icons = [item for item in icons if item.get("type") == "image/png"]
png_sizes = {item.get("sizes") for item in png_icons}
missing = required_pngs - png_sizes
if missing:
    raise SystemExit(f"Manifest must advertise PNG icons at 192x192 and 512x512; missing: {sorted(missing)}")

for icon in png_icons:
    size = icon.get("sizes")
    expected = int(size.split("x", 1)[0]) if isinstance(size, str) and "x" in size else None
    src = icon.get("src", "")
    parsed = urlparse(src)
    if parsed.scheme or parsed.netloc or not src.startswith("/"):
        raise SystemExit(f"Icon URL must be a same-origin absolute path: {src!r}")
    path = ROOT / "src" / Path(parsed.path).name
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise SystemExit(f"Invalid PNG signature: {path}")
    offset = 8
    width = height = None
    saw_iend = False
    while offset + 12 <= len(data):
        length = struct.unpack(">I", data[offset:offset + 4])[0]
        chunk_type = data[offset + 4:offset + 8]
        end = offset + 12 + length
        if end > len(data):
            raise SystemExit(f"Truncated PNG chunk in {path}")
        payload = data[offset + 4:offset + 8 + length]
        expected_crc = struct.unpack(">I", data[offset + 8 + length:end])[0]
        if zlib.crc32(payload) & 0xFFFFFFFF != expected_crc:
            raise SystemExit(f"Invalid PNG CRC in {path} ({chunk_type.decode('ascii', 'replace')})")
        if chunk_type == b"IHDR":
            width, height = struct.unpack(">II", data[offset + 8:offset + 16])
        if chunk_type == b"IEND":
            saw_iend = True
            if end != len(data):
                raise SystemExit(f"Unexpected bytes after PNG IEND: {path}")
            break
        offset = end
    if not saw_iend or width != height or width != expected:
        raise SystemExit(f"Incomplete or unexpected PNG dimensions: {path} ({width}x{height}, expected {expected}x{expected})")
    if src not in server:
        raise SystemExit(f"Server does not expose manifest icon path {src}")
    if src not in service_worker:
        raise SystemExit(f"Service worker shell does not cache manifest icon path {src}")

svg_icons = [item for item in icons if item.get("type") == "image/svg+xml" and item.get("sizes") == "512x512"]
if not svg_icons:
    raise SystemExit("Manifest must retain the 512x512 SVG icon as a scalable fallback")
for icon in svg_icons:
    src = icon.get("src", "")
    parsed = urlparse(src)
    if parsed.scheme or parsed.netloc or not src.startswith("/"):
        raise SystemExit(f"Icon URL must be a same-origin absolute path: {src!r}")
    path = ROOT / "src" / Path(parsed.path).name
    content = path.read_text(encoding="utf-8")
    if "<svg" not in content or 'viewBox="0 0 512 512"' not in content:
        raise SystemExit(f"Invalid 512 SVG icon: {path}")
    if src not in server:
        raise SystemExit(f"Server does not expose manifest icon path {src}")

if 'rel="apple-touch-icon"' not in html or 'apple-mobile-web-app-capable' not in html:
    raise SystemExit("iOS home-screen metadata or touch icon is missing")
if "beforeinstallprompt" not in pwa or 'serviceWorker.register("/sw.js"' not in pwa:
    raise SystemExit("PWA install prompt or service worker registration is missing")
if 'scope: "/brisa-play/"' not in pwa or 'Service-Worker-Allowed": "/brisa-play/"' not in server:
    raise SystemExit("Service worker scope must match the Brisa Play manifest scope")

csp_match = __import__("re").search(r'"Content-Security-Policy": `([^\n]+)`', server)
if not csp_match:
    raise SystemExit("Server Content-Security-Policy header is missing")
csp = csp_match.group(1)
if "default-src 'none'" not in csp or "manifest-src 'self'" not in csp:
    raise SystemExit("CSP must keep default-src 'none' and explicitly allow same-origin PWA manifests")

print("PWA manifest, 192/512 PNG icons, SVG fallback, iOS metadata and scoped service worker and CSP manifest policy are valid.")
