"""Lists the commits I or Claude on claude.ai/code authored in each local repo the logs name, merge commits left out."""

import subprocess
from pathlib import Path

from repo import repo_identity

GIT_LOG_TIMEOUT_SECONDS = 60
RECORD = "\x1e"
FIELD = "\x1f"
BINARY_COUNT = "-"
CLAUDE_EMAIL = "noreply@anthropic.com"
GITHUB_NOREPLY = "@users.noreply.github.com"


def git(root, *arguments):
    try:
        result = subprocess.run(["git", *arguments], cwd=root, capture_output=True, text=True, timeout=GIT_LOG_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout if result.returncode == 0 else None


def line_count(value):
    return 0 if value == BINARY_COUNT else int(value)


def parse_log(output):
    """Pairs each commit with its author's name and email, lowercased."""
    commits = []
    for record in output.split(RECORD)[1:]:
        header, _, numstat = record.partition("\n")
        sha, authored_at, name, email = header.split(FIELD)
        counts = [line.split("\t", 2) for line in numstat.splitlines() if line.strip()]
        commit = {
            "sha": sha,
            "authoredAt": authored_at,
            "additions": sum(line_count(added) for added, _, _ in counts),
            "deletions": sum(line_count(deleted) for _, deleted, _ in counts),
        }
        commits.append(((name.lower(), email.lower()), commit))
    return commits


def my_identities(root, github_login):
    """The author names and emails that are me, or Claude working for me on claude.ai/code."""
    name = (git(root, "config", "user.name") or "").strip().lower()
    email = (git(root, "config", "user.email") or "").strip().lower()
    emails = {CLAUDE_EMAIL} | ({email} if email else set())
    if github_login:
        emails.add(f"{github_login.lower()}{GITHUB_NOREPLY}")
    return name, emails, f"+{github_login.lower()}{GITHUB_NOREPLY}" if github_login else None


def root_commits(root, github_login):
    my_name, my_emails, my_numbered_noreply = my_identities(root, github_login)
    output = git(root, "log", "--all", "--no-merges", f"--format={RECORD}%H{FIELD}%aI{FIELD}%an{FIELD}%ae", "--numstat")
    return [
        commit
        for (name, email), commit in (parse_log(output) if output else [])
        if email in my_emails or (my_name and name == my_name) or (my_numbered_noreply and email.endswith(my_numbered_noreply))
    ]


def my_commits(roots, github_login=None):
    commits = {}
    for root in dict.fromkeys(roots):
        if not Path(root).is_dir():
            continue
        identity = repo_identity(Path(root))
        for commit in root_commits(root, github_login):
            commits.setdefault((identity["root"], commit["sha"]), {**commit, **identity})
    return list(commits.values())
