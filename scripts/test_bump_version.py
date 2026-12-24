import tempfile
import unittest
from pathlib import Path

from bump_version import bump_version


class VersionBumpChecks(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "Cargo.toml").write_text(
            '[package]\nname = "brisa-browser"\nversion = "1.0.27"\n\n'
            '[dependencies]\nserde = "1"\n', encoding="utf-8"
        )
        (self.root / "Cargo.lock").write_text(
            'version = 4\n\n[[package]]\nname = "brisa-browser"\nversion = "1.0.27"\n'
            'dependencies = ["serde"]\n\n[[package]]\nname = "serde"\nversion = "1.0.0"\n',
            encoding="utf-8"
        )

    def versions(self):
        import tomllib
        cargo = tomllib.loads((self.root / "Cargo.toml").read_text())
        lock = tomllib.loads((self.root / "Cargo.lock").read_text())
        root = [p for p in lock["package"] if p["name"] == "brisa-browser" and "source" not in p]
        return cargo["package"]["version"], root[0]["version"]

    def test_patch_bump_updates_both_files(self):
        self.assertEqual(bump_version(self.root, "patch"), ("1.0.27", "1.0.28"))
        self.assertEqual(self.versions(), ("1.0.28", "1.0.28"))

    def test_minor_bump_resets_patch(self):
        bump_version(self.root, "minor")
        self.assertEqual(self.versions(), ("1.1.0", "1.1.0"))

    def test_major_bump_resets_minor_and_patch(self):
        bump_version(self.root, "major")
        self.assertEqual(self.versions(), ("2.0.0", "2.0.0"))

    def test_mismatched_lock_is_rejected_without_writing(self):
        lock = self.root / "Cargo.lock"
        lock.write_text(lock.read_text().replace('version = "1.0.27"', 'version = "1.0.26"', 1))
        before = (self.root / "Cargo.toml").read_text()
        with self.assertRaisesRegex(ValueError, "Cargo.lock"):
            bump_version(self.root, "patch")
        self.assertEqual((self.root / "Cargo.toml").read_text(), before)

    def test_invalid_part_is_rejected(self):
        with self.assertRaises(ValueError):
            bump_version(self.root, "release")


if __name__ == "__main__":
    unittest.main()
