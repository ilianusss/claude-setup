"""What the GitHub and GitLab syncs share: the CLI call, the cache file and the merge of fetched pull requests."""

from __future__ import annotations

import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

RunQuery = Callable[[str, dict], dict]
CLI_TIMEOUT_SECONDS = 60
TIMESTAMP_FORMAT = "%Y-%m-%dT%H:%M:%SZ"


class ForgeUnavailable(Exception):
    pass


class GraphqlCli:
    """Runs a GraphQL query through gh or glab, which hold the credentials, and counts the requests."""

    def __init__(self, command: list[str]) -> None:
        self.command = command
        self.requests = 0

    def __call__(self, query: str, variables: dict) -> dict:
        self.requests += 1
        arguments = [*self.command, "-f", f"query={query}"]
        for name, value in variables.items():
            if isinstance(value, int):
                arguments += ["-F", f"{name}={value}"]
            elif value is not None:
                arguments += ["-f", f"{name}={value}"]
        try:
            result = subprocess.run(arguments, capture_output=True, text=True, timeout=CLI_TIMEOUT_SECONDS, check=False)
        except FileNotFoundError as error:
            raise ForgeUnavailable(f"{self.command[0]} is not installed") from error
        except subprocess.TimeoutExpired as error:
            raise ForgeUnavailable(f"{self.command[0]} got no answer within {CLI_TIMEOUT_SECONDS} s") from error
        if result.returncode != 0:
            message = result.stderr.strip().splitlines()
            raise ForgeUnavailable(message[0] if message else f"{self.command[0]} exited with status {result.returncode}")
        try:
            answer = json.loads(result.stdout)
        except json.JSONDecodeError as error:
            raise ForgeUnavailable(f"{self.command[0]} returned an unreadable answer") from error
        if not isinstance(answer, dict) or not isinstance(answer.get("data"), dict):
            errors = answer.get("errors") if isinstance(answer, dict) else None
            raise ForgeUnavailable(str(errors[0].get("message")) if errors else f"{self.command[0]} returned no data")
        return answer["data"]


def read_cache(path: Path, version: int) -> dict | None:
    try:
        cache = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        print(f"⚠ {path} unreadable ({error}): fetching everything again", file=sys.stderr)
        return None
    if not isinstance(cache, dict) or cache.get("version") != version:
        print(f"⚠ {path} has an outdated shape: fetching everything again", file=sys.stderr)
        return None
    return cache


def write_cache(path: Path, cache: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_suffix(".tmp")
    partial.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    partial.replace(path)


def timestamp(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime(TIMESTAMP_FORMAT)


def parse_timestamp(value: str) -> datetime:
    return datetime.strptime(value, TIMESTAMP_FORMAT).replace(tzinfo=timezone.utc)


def merge_pull_requests(cached: list[dict], fetched: list[dict]) -> list[dict]:
    merged = {(pr["repo"], pr["number"]): pr for pr in cached}
    merged.update(((pr["repo"], pr["number"]), pr) for pr in fetched)
    return list(merged.values())


def login_of(actor: dict | None) -> str | None:
    return actor.get("login") or actor.get("username") if actor else None
