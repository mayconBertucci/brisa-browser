import tempfile
import unittest
from pathlib import Path

from verify_release import digest, prepare, read_version


class ReleaseChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "Cargo.toml").write_text('[package]\nname = "brisa-browser"\nversion = "1.0.27"\n')
        (self.root / "Cargo.lock").write_text('[[package]]\nname = "brisa-browser"\nversion = "1.0.27"\n')
        self.windows = self.root / "windows"
        self.macos = self.root / "macos"
        self.output = self.root / "output"
        self.windows.mkdir()
        self.macos.mkdir()
        self.populate(self.windows, "Brisa-1.0.27-Windows-x64.exe", "Brisa-Windows-x64.exe", "SHA256SUMS.txt")
        self.populate(self.macos, "Brisa-1.0.27-macOS.dmg", "Brisa-macOS.dmg", "SHA256SUMS-macOS.txt")

    def populate(self, folder, versioned, alias, manifest):
        for name in (versioned, alias):
            (folder / name).write_bytes(b"fixture")
        (folder / manifest).write_bytes(
            "".join(f"{digest(folder / name)}  {name}\r\n" for name in (versioned, alias)).encode()
        )

    def run_prepare(self):
        prepare(self.root, "1.0.27", self.windows, self.macos, self.output)

    def test_valid_release(self):
        self.assertEqual(read_version(self.root), "1.0.27")
        self.run_prepare()
        self.assertEqual(len(list(self.output.iterdir())), 7)
        self.assertEqual(len((self.output / "SHA256SUMS-Release.txt").read_text().splitlines()), 6)

    def test_lock_mismatch(self):
        (self.root / "Cargo.lock").write_text('[[package]]\nname = "brisa-browser"\nversion = "1.0.26"\n')
        with self.assertRaisesRegex(ValueError, "Cargo.lock"):
            self.run_prepare()

    def test_stale_installer(self):
        (self.windows / "Brisa-1.0.27-Windows-x64.exe").rename(self.windows / "Brisa-1.0.26-Windows-x64.exe")
        with self.assertRaisesRegex(ValueError, "Unexpected or missing"):
            self.run_prepare()

    def test_corrupted_artifact(self):
        (self.macos / "Brisa-macOS.dmg").write_bytes(b"corrupted")
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            self.run_prepare()

    def test_missing_alias(self):
        (self.macos / "Brisa-macOS.dmg").unlink()
        with self.assertRaisesRegex(ValueError, "Unexpected or missing"):
            self.run_prepare()

    def test_wrong_version(self):
        with self.assertRaisesRegex(ValueError, "differs"):
            prepare(self.root, "1.0.26", self.windows, self.macos, self.output)

    def test_duplicate_manifest_entry(self):
        manifest = self.windows / "SHA256SUMS.txt"
        manifest.write_text(manifest.read_text() + manifest.read_text())
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.run_prepare()


if __name__ == "__main__":
    unittest.main()
