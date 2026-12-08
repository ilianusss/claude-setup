"""Lists the commits I authored in each local repo the logs name, merge commits left out."""

import subprocess
from pathlib import Path

from repo import repo_identity

GIT_LOG_TIMEOUT_SECONDS = 60
RECORD = "\x1e"
FIELD = "\x1f"
BINARY_COUNT = "-"


def git(root, *arguments):
    try:
        result = subprocess.run(["git", *arguments], cwd=root, capture_output=True, text=True, timeout=GIT_LOG_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout if result.returncode == 0 else None


def line_count(value):
    return 0 if value == BINARY_COUNT else int(value)


def parse_log(output):
    commits = []
    for record in output.split(RECORD)[1:]:
        header, _, numstat = record.partition("\n")
        sha, authored_at = header.split(FIELD)
        counts = [line.split("\t", 2) for line in numstat.splitlines() if line.strip()]
        commits.append(
            {
                "sha": sha,
                "authoredAt": authored_at,
                "additions": sum(line_count(added) for added, _, _ in counts),
                "deletions": sum(line_count(deleted) for _, deleted, _ in counts),
            }
        )
    return commits


def root_commits(root):
    email = (git(root, "config", "user.email") or "").strip()
    if not email:
        return []
    output = git(root, "log", "--all", "--no-merges", "--fixed-strings", f"--author=<{email}>", f"--format={RECORD}%H{FIELD}%aI", "--numstat")
    return parse_log(output) if output else []


def my_commits(roots):
    commits = {}
    for root in dict.fromkeys(roots):
        if not Path(root).is_dir():
            continue
        identity = repo_identity(Path(root))
        for commit in root_commits(root):
            commits.setdefault((identity["root"], commit["sha"]), {**commit, **identity})
    return list(commits.values())
