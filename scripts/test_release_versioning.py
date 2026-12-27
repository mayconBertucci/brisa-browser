import unittest
from release_versioning import determine_bump


class DetermineBumpTests(unittest.TestCase):
    def test_scoped_fix_is_patch(self):
        self.assertEqual(determine_bump([("fix(party): correct metadata", "")]), "patch")

    def test_scoped_feature_is_minor(self):
        self.assertEqual(determine_bump([("feat(player): add queue", "")]), "minor")

    def test_scoped_breaking_change_is_major(self):
        self.assertEqual(determine_bump([("fix(api)!: change contract", "")]), "major")

    def test_breaking_footer_is_major(self):
        self.assertEqual(
            determine_bump([("feat(api): revise contract", "Details\n\nBREAKING CHANGE: old clients break")]),
            "major",
        )

    def test_highest_bump_wins(self):
        self.assertEqual(
            determine_bump([("fix(ui): correct layout", ""), ("feat(player): add queue", "")]),
            "minor",
        )

    def test_docs_and_ci_do_not_release(self):
        self.assertEqual(
            determine_bump([("docs(readme): clarify setup", ""), ("ci: update runner", "")]),
            "none",
        )

    def test_natural_language_fix_title_is_patch(self):
        self.assertEqual(determine_bump([("Fix resume playback selection", "")]), "patch")

    def test_natural_language_feature_title_is_minor(self):
        self.assertEqual(determine_bump([("Add Brisa Play PWA manifest", "")]), "minor")

    def test_merge_commit_uses_pull_request_title(self):
        self.assertEqual(
            determine_bump([("Merge pull request #19 from feature/pwa", "\nAdd Brisa Play PWA manifest and registration")]),
            "minor",
        )

    def test_merge_commit_with_fix_title_is_patch(self):
        self.assertEqual(
            determine_bump([("Merge pull request #18 from feature/fix", "\nFix resume playback selection and hydrate media details")]),
            "patch",
        )


if __name__ == "__main__":
    unittest.main()
