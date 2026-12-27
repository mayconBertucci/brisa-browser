"""Determine semantic version bumps from Conventional Commit and PR titles."""
import argparse
import re
import subprocess

HEADER = re.compile(r"^([a-z][a-z0-9-]*)(?:\([^)]+\))?(!)?:\s+\S")
BREAKING = re.compile(r"(?m)^BREAKING CHANGE:\s*\S|^BREAKING-CHANGE:\s*\S")
NATURAL_TITLES = {
    "minor": {"add", "implement", "introduce", "create", "support", "enable", "allow", "integrate", "provide", "build", "redesign"},
    "patch": {"fix", "correct", "resolve", "prevent", "handle", "repair", "improve", "harden", "optimize", "refactor", "update", "adjust"},
}


def _title_candidates(subject, body):
    yield subject.strip()
    # GitHub merge commits keep the actual PR title in the first non-empty body line.
    if subject.startswith("Merge pull request ") or subject.startswith("Merge branch "):
        for line in body.splitlines():
            line = line.strip()
            if line:
                yield line
                break


def _classify(title, body):
    match = HEADER.match(title)
    if match:
        kind, breaking = match.groups()
        if breaking or BREAKING.search(body):
            return "major"
        if kind == "feat":
            return "minor"
        if kind in {"fix", "perf", "refactor", "revert"}:
            return "patch"
        return "none"

    if BREAKING.search(body):
        return "major"
    first_word = re.match(r"^([A-Za-z]+)(?:\b|:)", title)
    if not first_word:
        return "none"
    verb = first_word.group(1).lower()
    for bump, verbs in NATURAL_TITLES.items():
        if verb in verbs:
            return bump
    return "none"


def determine_bump(commits):
    selected = "none"
    rank = {"none": 0, "patch": 1, "minor": 2, "major": 3}
    for subject, body in commits:
        for title in _title_candidates(subject, body):
            candidate = _classify(title, body)
            if rank[candidate] > rank[selected]:
                selected = candidate
    return selected


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", required=True)
    parser.add_argument("--until", default="HEAD")
    args = parser.parse_args()
    output = subprocess.check_output(
        ["git", "log", f"{args.since}..{args.until}", "--format=%s%x1f%b%x1e"],
        text=True,
    )
    commits = []
    for record in output.split("\x1e"):
        record = record.strip("\n")
        if record:
            subject, separator, body = record.partition("\x1f")
            if separator:
                commits.append((subject, body))
    print(determine_bump(commits))


if __name__ == "__main__":
    main()
