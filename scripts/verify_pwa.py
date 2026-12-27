#!/usr/bin/env python3
"""Validate the Brisa Play install manifest and the raster icons it advertises."""
from __future__ import annotations

import json
import re
import struct
import sys
import zlib
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / "src/manifest.webmanifest").read_text(encoding="utf-8"))
server = (ROOT / "party/server.mjs").read_text(encoding="utf-8")
pwa = (ROOT / "src/pwa.js").read_text(encoding="utf-8")

scope = manifest.get("scope", "/")
start_url = manifest.get("start_url", "/")
if not start_url.startswith(scope):
    raise SystemExit(f"start_url {start_url!r} is outside manifest scope {scope!r}")
if manifest.get("display") not in {"standalone", "fullscreen", "minimal-ui"}:
    raise SystemExit("Manifest display mode is not installable")

png_icons = [item for item in manifest.get("icons", []) if item.get("type") == "image/png"]
required = {192, 512}
found = set()
for icon in png_icons:
    src = icon.get("src", "")
    parsed = urlparse(src)
    if parsed.scheme or parsed.netloc or not src.startswith("/"):
        raise SystemExit(f"Icon URL must be a same-origin absolute path: {src!r}")
    path = ROOT / "src" / Path(parsed.path).name
    data = path.read_bytes()
    if data[:8] != b"\\x89PNG\\r\\n\\x1a\\n":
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
    if not saw_iend or width != height:
        raise SystemExit(f"Incomplete or non-square PNG: {path}")
    declared = icon.get("sizes", "")
    if declared != f"{width}x{height}":
        raise SystemExit(f"Icon size mismatch for {src}: manifest={declared}, file={width}x{height}")
    if src not in server:
        raise SystemExit(f"Server does not expose manifest icon path {src}")
    found.add(width)

if not required.issubset(found):
    raise SystemExit(f"Manifest must contain valid 192x192 and 512x512 PNG icons; found {sorted(found)}")
if "beforeinstallprompt" not in pwa or 'serviceWorker.register' not in pwa:
    raise SystemExit("PWA install prompt or service worker registration is missing")

print("PWA manifest, service-worker registration and 192/512 PNG icons are valid.")
