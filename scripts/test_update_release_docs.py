import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import update_release_docs as docs


class ReleaseDocsTests(unittest.TestCase):
    def test_update_readme_replaces_release_title_and_removes_stale_installer_version(self):
        source = "# Brisa 1.0.25\n\nO instalador da versão 1.0.25 é distribuído sem assinatura Authenticode.\n"
        result = docs.update_readme(source, "1.3.1")
        self.assertIn("# Brisa 1.3.1", result)
        self.assertIn("O instalador do Windows é distribuído sem assinatura Authenticode.", result)
        self.assertNotIn("1.0.25", result)

    def test_update_page_changes_only_current_release_labels_and_privacy_link(self):
        source = """<p><strong>Brisa 1.0.25</strong></p>
<p><strong>Brisa 1.0.25</strong></p>
<h2>What we checked in Brisa 1.0.9</h2>
<a href="https://github.com/mayconBertucci/brisa-browser/blob/v1.0.25/PRIVACIDADE.md">Privacy</a>"""
        result = docs.update_page(source, "1.3.1", Path("docs/en.html"))
        self.assertEqual(result.count("<p><strong>Brisa 1.3.1</strong></p>"), 2)
        self.assertIn("What we checked in Brisa 1.0.9", result)
        self.assertIn("/blob/v1.3.1/PRIVACIDADE.md", result)

    def test_invalid_version_is_rejected(self):
        with self.assertRaises(ValueError):
            docs.validate_version("v1.3.1")


if __name__ == "__main__":
    unittest.main()
