"""Determine semantic version bumps from Conventional Commit messages."""
import argparse
import re
import subprocess

HEADER = re.compile(r"^([a-z][a-z0-9-]*)(?:\([^)]+\))?(!)?:\s+\S")
BREAKING = re.compile(r"(?m)^BREAKING CHANGE:\s*\S|^BREAKING-CHANGE:\s*\S")


def determine_bump(commits):
    selected = "none"
    rank = {"none": 0, "patch": 1, "minor": 2, "major": 3}
    for subject, body in commits:
        match = HEADER.match(subject.strip())
        if not match:
            continue
        kind, breaking = match.groups()
        if breaking or BREAKING.search(body):
            candidate = "major"
        elif kind == "feat":
            candidate = "minor"
        elif kind in {"fix", "perf", "refactor", "revert"}:
            candidate = "patch"
        else:
            continue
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
