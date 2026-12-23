"""Fail-closed version and artifact checks for the Brisa release pipeline."""
import argparse
import hashlib
from pathlib import Path
import re
import shutil
import tomllib

VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")


def read_version(root):
    with (root / "Cargo.toml").open("rb") as stream:
        package = tomllib.load(stream)["package"]
    version = package["version"]
    if not VERSION.fullmatch(version) or any(int(part) > 65535 for part in version.split(".")):
        raise ValueError(f"Invalid three-part Windows-compatible version: {version}")
    with (root / "Cargo.lock").open("rb") as stream:
        entries = tomllib.load(stream)["package"]
    locked = [p["version"] for p in entries if p["name"] == package["name"] and "source" not in p]
    if locked != [version]:
        raise ValueError(f"Cargo.lock version {locked} differs from Cargo.toml {version}")
    return version


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_platform(folder, versioned, alias, manifest):
    expected = {versioned, alias, manifest}
    if {p.name for p in folder.iterdir()} != expected:
        raise ValueError(f"Unexpected or missing artifacts in {folder}: expected {sorted(expected)}")
    for name in expected:
        path = folder / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"Invalid or empty artifact: {path}")
    hashes = {}
    for line in (folder / manifest).read_text(encoding="ascii").splitlines():
        match = re.fullmatch(r"([0-9a-fA-F]{64})  (.+)", line)
        if not match:
            raise ValueError(f"Malformed hash manifest: {manifest}")
        checksum, name = match.groups()
        if name not in {versioned, alias} or name in hashes:
            raise ValueError(f"Unexpected or duplicate entry in {manifest}: {name}")
        hashes[name] = checksum.lower()
    if set(hashes) != {versioned, alias} or hashes[versioned] != hashes[alias]:
        raise ValueError(f"Missing hashes or aliases differ: {manifest}")
    for name, checksum in hashes.items():
        if digest(folder / name) != checksum:
            raise ValueError(f"SHA-256 mismatch: {name}")
    return [folder / name for name in sorted(expected)]


def prepare(root, version, windows, macos, output):
    if read_version(root) != version:
        raise ValueError("Artifact version differs from the checked-out project")
    files = verify_platform(windows, f"Brisa-{version}-Windows-x64.exe",
                            "Brisa-Windows-x64.exe", "SHA256SUMS.txt")
    files += verify_platform(macos, f"Brisa-{version}-macOS.dmg",
                             "Brisa-macOS.dmg", "SHA256SUMS-macOS.txt")
    output.mkdir(parents=True, exist_ok=False)
    for path in files:
        shutil.copyfile(path, output / path.name)
    manifest = "".join(f"{digest(path)}  {path.name}\n" for path in sorted(output.iterdir()))
    (output / "SHA256SUMS-Release.txt").write_text(manifest, encoding="ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("version")
    package = commands.add_parser("prepare")
    package.add_argument("--version", required=True)
    for name in ("windows", "macos", "output"):
        package.add_argument(f"--{name}", type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    if args.command == "version":
        print(read_version(root))
    else:
        prepare(root, args.version, args.windows, args.macos, args.output)
        print("Release artifacts verified.")


if __name__ == "__main__":
    main()
