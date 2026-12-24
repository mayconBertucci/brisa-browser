"""Bump the Brisa package version and its Cargo.lock root entry together."""
import argparse
from pathlib import Path
import re
import tomllib

VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")


def bump_version(root: Path, part: str) -> tuple[str, str]:
    if part not in {"patch", "minor", "major"}:
        raise ValueError(f"Unsupported version component: {part}")
    cargo_path = root / "Cargo.toml"
    lock_path = root / "Cargo.lock"
    cargo_text = cargo_path.read_text(encoding="utf-8")
    lock_text = lock_path.read_text(encoding="utf-8")
    package = tomllib.loads(cargo_text)["package"]
    current = package["version"]
    match = VERSION.fullmatch(current)
    if not match or any(int(value) > 65535 for value in match.groups()):
        raise ValueError(f"Invalid Windows-compatible three-part version: {current}")

    major, minor, patch = map(int, match.groups())
    if part == "major":
        major, minor, patch = major + 1, 0, 0
    elif part == "minor":
        minor, patch = minor + 1, 0
    else:
        patch += 1
    next_version = f"{major}.{minor}.{patch}"
    if any(value > 65535 for value in (major, minor, patch)):
        raise ValueError(f"Version exceeds Windows file-version limits: {next_version}")

    cargo_match = re.search(r"(?ms)^\[package\]\s*\n(.*?)(?=^\[|\Z)", cargo_text)
    if not cargo_match:
        raise ValueError("Cargo.toml has no [package] table")
    version_line = re.compile(r'(?m)^(\s*version\s*=\s*")' + re.escape(current) + r'("\s*(?:#.*)?)$')
    package_block, count = version_line.subn(r"\g<1>" + next_version + r"\g<2>", cargo_match.group(1), count=1)
    if count != 1:
        raise ValueError("Could not uniquely update [package].version in Cargo.toml")
    next_cargo = cargo_text[:cargo_match.start(1)] + package_block + cargo_text[cargo_match.end(1):]

    lock = tomllib.loads(lock_text)
    roots = [entry for entry in lock["package"]
             if entry["name"] == package["name"] and "source" not in entry]
    if len(roots) != 1 or roots[0]["version"] != current:
        raise ValueError("Cargo.lock root package does not match Cargo.toml")
    blocks = re.split(r"(?=^\[\[package\]\])", lock_text, flags=re.MULTILINE)
    updated_blocks = []
    replaced = 0
    for block in blocks:
        if re.search(r'(?m)^name\s*=\s*"' + re.escape(package["name"]) + r'"$', block) and not re.search(r"(?m)^source\s*=", block):
            block, count = re.subn(
                r'(?m)^(version\s*=\s*")' + re.escape(current) + r'(")$',
                r"\g<1>" + next_version + r"\g<2>", block, count=1
            )
            replaced += count
        updated_blocks.append(block)
    if replaced != 1:
        raise ValueError("Could not uniquely update the root package in Cargo.lock")
    next_lock = "".join(updated_blocks)

    cargo_path.write_text(next_cargo, encoding="utf-8")
    lock_path.write_text(next_lock, encoding="utf-8")
    return current, next_version


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("part", choices=("patch", "minor", "major"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent)
    args = parser.parse_args()
    previous, current = bump_version(args.root, args.part)
    print(f"Brisa version: {previous} -> {current}")
    print("Cargo.toml and Cargo.lock updated. Commit both files; CI/CD will build and publish after merge to main.")


if __name__ == "__main__":
    main()
