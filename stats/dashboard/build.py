#!/usr/bin/env python3
"""Builds dist/ from src/, the usage logs, local git and the GitHub and GitLab syncs, then prints the page's file:// URI."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

DASHBOARD_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(DASHBOARD_DIR.parent / "hooks"))

import forge
import git_log
import github_sync
import gitlab_sync
from store import DATA_DIR, LIMITS_LOG, SESSION_LOG, SKILL_LOG

SOURCE_DIR = DASHBOARD_DIR / "src"
OUTPUT_DIR = DASHBOARD_DIR / "dist"
CACHE_DIR = DATA_DIR / "cache"
GITHUB_CACHE = CACHE_DIR / "github.json"
GITLAB_CACHE = CACHE_DIR / "gitlab.json"
INTERRUPTED_EXIT_CODE = 130


def read_jsonl(log: Path) -> list[tuple[int, object]]:
    entries = []
    for line_number, line in enumerate(log.read_text(encoding="utf-8", errors="replace").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            entries.append((line_number, json.loads(line)))
        except json.JSONDecodeError as error:
            print(f"⚠ {log}:{line_number} skipped: invalid JSON ({error.msg})", file=sys.stderr)
    return entries


def logged_entries(log_dir: Path):
    for log in sorted(log_dir.glob("*.jsonl")):
        for line_number, entry in read_jsonl(log):
            yield f"{log}:{line_number}", entry


def aware_moment(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else None


def read_skills(log_dir: Path) -> list[dict]:
    skills = []
    for where, entry in logged_entries(log_dir):
        if not isinstance(entry, dict) or not isinstance(entry.get("skill"), str) or aware_moment(entry.get("ts")) is None:
            print(f"⚠ {where} skipped: not a skill use", file=sys.stderr)
            continue
        skills.append(
            {
                "ts": entry["ts"],
                "skill": entry["skill"],
                "trigger": entry.get("trigger"),
                "repo": entry.get("repo"),
                "root": entry.get("root"),
                "agent": entry.get("agent"),
                "session": entry.get("session_id"),
            }
        )
    return skills


def read_sessions(log_dir: Path) -> list[dict]:
    latest: dict[str, tuple[datetime, dict]] = {}
    for where, entry in logged_entries(log_dir):
        start = aware_moment(entry.get("start")) if isinstance(entry, dict) else None
        end = aware_moment(entry.get("end")) if isinstance(entry, dict) else None
        if start is None or end is None or not isinstance(entry.get("session_id"), str):
            print(f"⚠ {where} skipped: not a session summary", file=sys.stderr)
            continue
        kept = latest.get(entry["session_id"])
        if kept is None or end > kept[0]:
            latest[entry["session_id"]] = (end, entry)
    return sorted((session for _, session in latest.values()), key=lambda session: aware_moment(session["start"]))


def plan_window(window: object) -> dict | None:
    if not isinstance(window, dict):
        return None
    used, resets_at = window.get("used_percentage"), window.get("resets_at")
    if isinstance(used, bool) or not isinstance(used, (int, float)) or isinstance(resets_at, bool) or not isinstance(resets_at, int):
        return None
    return {"used": used, "resetsAt": resets_at}


def read_limits(log_dir: Path) -> list[dict]:
    points = []
    for where, entry in logged_entries(log_dir):
        weekly = plan_window(entry.get("seven_day")) if isinstance(entry, dict) else None
        if weekly is None or aware_moment(entry.get("ts")) is None:
            print(f"⚠ {where} skipped: not a plan point", file=sys.stderr)
            continue
        points.append({"ts": entry["ts"], **weekly, "fiveHour": plan_window(entry.get("five_hour"))})
    return sorted(points, key=lambda point: aware_moment(point["ts"]))


def logged_repos(skills: list[dict], sessions: list[dict]) -> set[str]:
    return {item["repo"] for item in [*skills, *sessions] if item.get("repo")}


def only_logged(items: list[dict], logged: set[str]) -> list[dict]:
    return [item for item in items if not item.get("repo") or item["repo"] in logged]


def host_of(repo: str) -> str:
    return repo.split("/", 1)[0]


def mark_mine(pull_requests: list[dict], logins: dict[str, str]) -> list[dict]:
    def mine(pr: dict, actor: str | None) -> bool:
        login = logins.get(host_of(pr["repo"]))
        return login is not None and actor is not None and actor.lower() == login.lower()

    def without_author(item: dict, pr: dict) -> dict:
        kept = {key: value for key, value in item.items() if key != "author"}
        return {**kept, "byMe": mine(pr, item["author"])}

    return [
        {
            **{key: value for key, value in pr.items() if key != "author"},
            "isMine": mine(pr, pr["author"]),
            "reviews": [without_author(review, pr) for review in pr["reviews"]],
            "comments": [without_author(comment, pr) for comment in pr["comments"]],
        }
        for pr in pull_requests
    ]


def forge_of(host: str) -> str:
    if host == github_sync.HOST:
        return "github"
    return "gitlab" if gitlab_sync.GITLAB_HOST_MARK in host else host


def repo_list(skills: list[dict], sessions: list[dict], commits: list[dict], pull_requests: list[dict]) -> list[dict]:
    activity = (
        [(item["repo"], item["ts"]) for item in skills]
        + [(item["repo"], item["end"]) for item in sessions]
        + [(item["repo"], item["authoredAt"]) for item in commits]
        + [(item["repo"], item["updatedAt"]) for item in pull_requests]
    )
    latest: dict[str, datetime] = {}
    for repo, value in activity:
        moment = aware_moment(value)
        if repo and moment and (repo not in latest or moment > latest[repo]):
            latest[repo] = moment
    return [
        {
            "key": repo,
            "name": repo.split("/", 1)[1],
            "host": host_of(repo),
            "forge": forge_of(host_of(repo)),
            "lastActivity": moment.astimezone(timezone.utc).isoformat(timespec="seconds"),
        }
        for repo, moment in sorted(latest.items(), key=lambda item: item[1], reverse=True)
    ]


def load_github(cache_path: Path, run_query: forge.RunQuery, now: datetime) -> dict | None:
    cache = forge.read_cache(cache_path, github_sync.CACHE_VERSION)
    print("GitHub: fetching every pull request involving me..." if cache is None else f"GitHub: fetching the pull requests updated since {cache['syncedAt']}...", file=sys.stderr)
    try:
        synced = github_sync.sync(cache, run_query, now)
    except (forge.ForgeUnavailable, KeyError, TypeError) as error:
        fallback = f"showing the data cached on {cache['syncedAt']}" if cache else "no GitHub pull requests"
        print(f"⚠ GitHub not synced ({error!r}): {fallback}", file=sys.stderr)
        return cache
    forge.write_cache(cache_path, synced)
    return synced


def load_gitlab(cache_path: Path, hosts: list[str], now: datetime) -> dict:
    cache = forge.read_cache(cache_path, gitlab_sync.CACHE_VERSION)
    print(f"GitLab: fetching the merge requests of {', '.join(hosts) or 'no host'}...", file=sys.stderr)
    synced = gitlab_sync.sync(cache, hosts, gitlab_sync.glab, now)
    forge.write_cache(cache_path, synced)
    return synced


def forge_data(github: dict | None, gitlab: dict) -> tuple[list[dict], dict[str, str], dict]:
    pull_requests = list(github["pullRequests"]) if github else []
    logins = {github_sync.HOST: github["login"]} if github else {}
    synced = {github_sync.HOST: github["syncedAt"]} if github else {}
    for host, entry in gitlab["hosts"].items():
        pull_requests += entry["pullRequests"]
        if entry["login"]:
            logins[host] = entry["login"]
        synced[host] = entry["syncedAt"]
    return pull_requests, logins, synced


def write_page(data: dict) -> None:
    shutil.rmtree(OUTPUT_DIR, ignore_errors=True)
    shutil.copytree(SOURCE_DIR, OUTPUT_DIR)
    # A page opened from file:// cannot fetch a JSON file, so the data ships as a script.
    (OUTPUT_DIR / "data.js").write_text(f"const USAGE_DATA = {json.dumps(data, ensure_ascii=False)};\n", encoding="utf-8")


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--refresh", action="store_true", help="fetch every pull request and merge request again instead of the ones updated since the last build")
    parser.add_argument("--offline", action="store_true", help="build from the cached pull requests and merge requests, without calling GitHub or GitLab")
    return parser.parse_args()


def main() -> None:
    arguments = parse_arguments()
    now = datetime.now(timezone.utc)
    skills = read_skills(DATA_DIR / SKILL_LOG)
    sessions = read_sessions(DATA_DIR / SESSION_LOG)
    if not skills and not sessions:
        raise SystemExit(f"✘ no usage logged in {DATA_DIR} yet: run make stats-backfill")
    if arguments.refresh:
        for cache in (GITHUB_CACHE, GITLAB_CACHE):
            cache.unlink(missing_ok=True)
    known_repos = [item["repo"] for item in [*skills, *sessions]]
    if arguments.offline:
        github = forge.read_cache(GITHUB_CACHE, github_sync.CACHE_VERSION)
        gitlab = forge.read_cache(GITLAB_CACHE, gitlab_sync.CACHE_VERSION) or {"hosts": {}}
    else:
        github = load_github(GITHUB_CACHE, github_sync.gh(), now)
        gitlab = load_gitlab(GITLAB_CACHE, gitlab_sync.gitlab_hosts(known_repos), now)
    pull_requests, logins, synced = forge_data(github, gitlab)
    logged = logged_repos(skills, sessions)
    pull_requests = only_logged(pull_requests, logged)
    roots = [item["root"] for item in [*skills, *sessions] if item.get("root")]
    commits = only_logged(git_log.my_commits(roots, logins.get(github_sync.HOST)), logged)
    write_page(
        {
            "generatedAt": now.isoformat(),
            "skills": skills,
            "sessions": sessions,
            "limits": read_limits(DATA_DIR / LIMITS_LOG),
            "commits": commits,
            "pullRequests": mark_mine(pull_requests, logins),
            "forgesSyncedAt": synced,
            "repos": repo_list(skills, sessions, commits, pull_requests),
        }
    )
    print((OUTPUT_DIR / "index.html").as_uri())


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("✘ interrupted", file=sys.stderr)
        sys.exit(INTERRUPTED_EXIT_CODE)
