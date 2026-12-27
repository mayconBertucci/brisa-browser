#!/usr/bin/env python3
"""Keep the README and public download pages aligned with the release version."""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
README = ROOT / "README.md"
PAGES = (ROOT / "docs/index.html", ROOT / "docs/en.html", ROOT / "docs/es.html")
VERSION_RE = re.compile(r"\d+\.\d+\.\d+")


def validate_version(value: str) -> str:
    if not VERSION_RE.fullmatch(value):
        raise ValueError(f"Invalid semantic version: {value}")
    return value


def update_readme(content: str, version: str) -> str:
    content, count = re.subn(
        r"(?m)^# Brisa \d+\.\d+\.\d+$", f"# Brisa {version}", content, count=1
    )
    if count != 1:
        raise ValueError("README.md must contain exactly one versioned Brisa title")
    content, count = re.subn(
        r"O instalador da versão \d+\.\d+\.\d+ é distribuído sem assinatura Authenticode\.",
        "O instalador do Windows é distribuído sem assinatura Authenticode.",
        content,
        count=1,
    )
    if count == 0 and "O instalador do Windows é distribuído sem assinatura Authenticode." not in content:
        raise ValueError("README.md is missing the Windows installer signature notice")
    return content


def update_page(content: str, version: str, path: Path) -> str:
    content, count = re.subn(
        r"(<p><strong>Brisa )\d+\.\d+\.\d+(</strong></p>)",
        rf"\g<1>{version}\g<2>",
        content,
    )
    if count != 2:
        raise ValueError(f"{path.relative_to(ROOT)} must have exactly two visible release-version labels; found {count}")
    content, count = re.subn(
        r"(brisa-browser/blob/)v\d+\.\d+\.\d+(/PRIVACIDADE\.md)",
        rf"\g<1>v{version}\g<2>",
        content,
    )
    if count != 1:
        raise ValueError(f"{path.relative_to(ROOT)} must have exactly one version-pinned privacy-policy link; found {count}")
    return content


def update(version: str) -> list[Path]:
    changed: list[Path] = []
    content = update_readme(README.read_text(encoding="utf-8"), version)
    if content != README.read_text(encoding="utf-8"):
        README.write_text(content, encoding="utf-8")
        changed.append(README)
    for path in PAGES:
        original = path.read_text(encoding="utf-8")
        updated = update_page(original, version, path)
        if updated != original:
            path.write_text(updated, encoding="utf-8")
            changed.append(path)
    verify(version)
    return changed


def verify(version: str) -> None:
    readme = README.read_text(encoding="utf-8")
    if not re.search(rf"(?m)^# Brisa {re.escape(version)}$", readme):
        raise ValueError(f"README.md title is not Brisa {version}")
    if "releases/latest/download/Brisa-Windows-x64.exe" not in readme:
        raise ValueError("README.md is missing the latest Windows installer URL")
    if "releases/latest/download/Brisa-macOS.dmg" not in readme:
        raise ValueError("README.md is missing the latest macOS installer URL")
    if "releases/latest/download/SHA256SUMS.txt" not in readme:
        raise ValueError("README.md is missing the latest SHA-256 URL")
    for path in PAGES:
        content = path.read_text(encoding="utf-8")
        labels = re.findall(r"<p><strong>Brisa (\d+\.\d+\.\d+)</strong></p>", content)
        if labels != [version, version]:
            raise ValueError(f"{path.relative_to(ROOT)} has inconsistent release labels: {labels}")
        if f"brisa-browser/blob/v{version}/PRIVACIDADE.md" not in content:
            raise ValueError(f"{path.relative_to(ROOT)} privacy policy link is not pinned to v{version}")
        for asset in ("Brisa-Windows-x64.exe", "Brisa-macOS.dmg", "SHA256SUMS.txt"):
            if f"releases/latest/download/{asset}" not in content:
                raise ValueError(f"{path.relative_to(ROOT)} is missing latest asset URL: {asset}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("update", "verify"))
    parser.add_argument("--version", required=True)
    args = parser.parse_args()
    version = validate_version(args.version)
    try:
        if args.command == "update":
            changed = update(version)
            print("Updated: " + (", ".join(str(p.relative_to(ROOT)) for p in changed) if changed else "no changes"))
        else:
            verify(version)
            print(f"README and all download pages match Brisa {version}")
    except (OSError, ValueError) as exc:
        print(f"release docs: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
