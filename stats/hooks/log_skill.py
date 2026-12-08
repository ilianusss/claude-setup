#!/usr/bin/env python3
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from repo import repo_identity
from store import DATA_DIR, SKILL_LOG, append

MCP_PROMPT = "mcp_prompt"


def skill_use(event):
    if event["hook_event_name"] == "UserPromptExpansion":
        return {"skill": event["command_name"], "trigger": "user", "source": event.get("command_source")}
    return {"skill": event["tool_input"]["skill"], "trigger": "model", "source": None}


def log_skill(event, data_dir, now):
    if event.get("expansion_type") == MCP_PROMPT:
        return
    line = {
        "ts": now.isoformat(timespec="seconds"),
        **skill_use(event),
        **repo_identity(Path(event["cwd"])),
        "agent": event.get("agent_type"),
        "session_id": event["session_id"],
    }
    append(data_dir / SKILL_LOG, now, line)


def main():
    log_skill(json.load(sys.stdin), DATA_DIR, datetime.now(timezone.utc))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"Skill use not logged: {error!r}")
