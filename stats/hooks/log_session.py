#!/usr/bin/env python3
import argparse
import json
import sys
from collections import Counter
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path

from repo import repo_identity
from store import DATA_DIR, SESSION_LOG, SKILL_LOG, append, read_jsonl

PROJECTS_DIR = Path.home() / ".claude" / "projects"
SYNTHETIC_MODEL = "<synthetic>"
SUBAGENT_TOOLS = {"Agent", "Task"}
SKILL_TOOL = "Skill"
DEFAULT_SUBAGENT = "general-purpose"
DETACHED_HEAD = "HEAD"
HUMAN_ORIGIN = "human"
GENERATED_PROMPT_PREFIXES = ("<local-command", "<task-notification")
MCP_TOOL_PREFIX = "mcp__"
COST_STATE_TOKENS = {
    "input": "inputTokens",
    "output": "outputTokens",
    "cache_read": "cacheReadInputTokens",
    "cache_creation": "cacheCreationInputTokens",
}
CACHE_TTLS = {"5m": "ephemeral_5m_input_tokens", "1h": "ephemeral_1h_input_tokens"}
MESSAGE_USAGE_TOKENS = {
    "input": "input_tokens",
    "output": "output_tokens",
    "cache_read": "cache_read_input_tokens",
    "cache_creation": "cache_creation_input_tokens",
}


def most_frequent(values):
    counts = Counter(value for value in values if isinstance(value, str) and value)
    return counts.most_common(1)[0][0] if counts else None


def main_cwd(lines):
    return most_frequent(line.get("cwd") for line in lines)


def utc_timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment.astimezone(timezone.utc) if moment.tzinfo else None


def last_value(lines, field):
    return next((line[field] for line in reversed(lines) if isinstance(line.get(field), str)), None)


def message(line):
    value = line.get("message")
    return value if isinstance(value, dict) else {}


def content_blocks(line):
    content = message(line).get("content")
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def assistant_lines(lines):
    return [line for line in lines if line.get("type") == "assistant"]


def is_typed_prompt(line):
    if line.get("type") != "user" or line.get("isMeta") or line.get("isSidechain") or line.get("isCompactSummary"):
        return False
    content = message(line).get("content")
    if not isinstance(content, str) and not any(block.get("type") == "text" for block in content_blocks(line)):
        return False
    origin = line.get("origin")
    if isinstance(origin, dict):
        return origin.get("kind") == HUMAN_ORIGIN
    return not (isinstance(content, str) and content.lstrip().startswith(GENERATED_PROMPT_PREFIXES))


def is_count(value):
    return isinstance(value, int) and not isinstance(value, bool)


def tokens(usage, fields):
    return {name: usage[field] if is_count(usage.get(field)) else 0 for name, field in fields.items()}


def last_cost_state(lines):
    return next(
        (line for line in reversed(lines) if line.get("type") == "cost-state" and isinstance(line.get("modelUsage"), dict)),
        None,
    )


def cost_state_models(cost_state):
    return {
        model: tokens(usage, COST_STATE_TOKENS)
        for model, usage in cost_state["modelUsage"].items()
        if model != SYNTHETIC_MODEL and isinstance(usage, dict)
    }


def model_reply_lines(lines):
    reply_lines = {}
    for line in assistant_lines(lines):
        reply = message(line)
        if (
            isinstance(reply.get("id"), str)
            and isinstance(reply.get("model"), str)
            and reply["model"] != SYNTHETIC_MODEL
            and isinstance(reply.get("usage"), dict)
        ):
            reply_lines[reply["id"]] = line
    return list(reply_lines.values())


def message_usage_models(reply_lines):
    models = {}
    for line in reply_lines:
        reply = message(line)
        totals = models.setdefault(reply["model"], dict.fromkeys(MESSAGE_USAGE_TOKENS, 0))
        for name, count in tokens(reply["usage"], MESSAGE_USAGE_TOKENS).items():
            totals[name] += count
    return models


def output_by_effort(reply_lines):
    models = {}
    for line in reply_lines:
        effort = line.get("effort")
        if not isinstance(effort, str) or not effort:
            continue
        reply = message(line)
        efforts = models.setdefault(reply["model"], {})
        efforts[effort] = efforts.get(effort, 0) + tokens(reply["usage"], MESSAGE_USAGE_TOKENS)["output"]
    return {model: dict(sorted(efforts.items())) for model, efforts in sorted(models.items())}


def cache_writes(reply_lines):
    models = {}
    for line in reply_lines:
        reply = message(line)
        split = reply["usage"].get("cache_creation")
        if not isinstance(split, dict):
            continue
        totals = models.setdefault(reply["model"], dict.fromkeys(CACHE_TTLS, 0))
        for ttl, field in CACHE_TTLS.items():
            totals[ttl] += split[field] if is_count(split.get(field)) else 0
    return dict(sorted(models.items()))


def context_size(line):
    counts = tokens(message(line)["usage"], MESSAGE_USAGE_TOKENS)
    return counts["input"] + counts["cache_read"] + counts["cache_creation"]


def main_replies(lines):
    replies = [line for line in model_reply_lines(lines) if not line.get("isSidechain") and utc_timestamp(line.get("timestamp"))]
    return sorted(replies, key=lambda line: utc_timestamp(line["timestamp"]))


def context_summary(replies):
    sizes = [context_size(line) for line in replies]
    return {"start": sizes[0], "peak": max(sizes), "total": sum(sizes), "replies": len(sizes)} if sizes else None


def recaches(replies):
    found = []
    for previous, line in zip(replies, replies[1:]):
        written = tokens(message(line)["usage"], MESSAGE_USAGE_TOKENS)["cache_creation"]
        if written > 0 and written * 2 >= context_size(line):
            moment = utc_timestamp(line["timestamp"])
            found.append(
                {
                    "ts": moment.isoformat(timespec="seconds"),
                    "model": message(line)["model"],
                    "tokens": written,
                    "idle_s": int((moment - utc_timestamp(previous["timestamp"])).total_seconds()),
                }
            )
    return found


def subagent_transcripts(subagents_dir):
    transcripts = []
    for path in sorted(subagents_dir.glob("*.jsonl")):
        with suppress(FileNotFoundError):
            transcripts.append((path, read_jsonl(path)))
    return transcripts


def agent_type_in(meta_path):
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return meta["agentType"] if isinstance(meta, dict) and isinstance(meta.get("agentType"), str) else None


def subagent_type(transcript_path):
    return agent_type_in(transcript_path.with_suffix(".meta.json"))


def tool_uses(lines):
    uses = {}
    for line in assistant_lines(lines):
        for block in content_blocks(line):
            if block.get("type") == "tool_use" and isinstance(block.get("id"), str) and isinstance(block.get("name"), str):
                uses[block["id"]] = (line, block)
    return list(uses.values())


def subagent_types_from_meta(subagents_dir):
    return [agent for agent in map(agent_type_in, sorted(subagents_dir.glob("*.meta.json"))) if agent is not None]


def subagent_types_from_tool_uses(uses):
    types = []
    for _, use in uses:
        if use["name"] not in SUBAGENT_TOOLS:
            continue
        tool_input = use.get("input") if isinstance(use.get("input"), dict) else {}
        subagent = tool_input.get("subagent_type")
        types.append(subagent if isinstance(subagent, str) else DEFAULT_SUBAGENT)
    return types


def tool_key(name):
    if not name.startswith(MCP_TOOL_PREFIX):
        return name
    return f"mcp:{name.removeprefix(MCP_TOOL_PREFIX).split('__', 1)[0]}"


def sorted_counts(values):
    return dict(sorted(Counter(values).items()))


def cost_state_totals(cost_state):
    if cost_state is None:
        return {"cost_usd": None, "lines_added": None, "lines_removed": None}
    cost = cost_state.get("totalCostUSD")
    added, removed = cost_state.get("totalLinesAdded"), cost_state.get("totalLinesRemoved")
    return {
        "cost_usd": round(cost, 4) if isinstance(cost, (int, float)) and not isinstance(cost, bool) else None,
        "lines_added": added if is_count(added) else None,
        "lines_removed": removed if is_count(removed) else None,
    }


def subagents_dir_of(transcript_path):
    return transcript_path.with_suffix("") / "subagents"


def session_summary(transcript_path, lines):
    timestamps = [moment for moment in map(utc_timestamp, (line.get("timestamp") for line in lines)) if moment]
    cwd = main_cwd(lines)
    if not timestamps or cwd is None:
        return None
    subagents_dir = subagents_dir_of(transcript_path)
    subagent_lines = [line for _, own in subagent_transcripts(subagents_dir) for line in own]
    reply_lines = model_reply_lines(lines + subagent_lines)
    cost_state = last_cost_state(lines)
    models = cost_state_models(cost_state) if cost_state is not None else message_usage_models(reply_lines)
    uses = tool_uses(lines)
    subagents = subagent_types_from_meta(subagents_dir) if subagents_dir.is_dir() else subagent_types_from_tool_uses(uses)
    branch = most_frequent(line.get("gitBranch") for line in lines)
    replies = main_replies(lines)
    return {
        "session_id": transcript_path.stem,
        "start": min(timestamps).isoformat(timespec="seconds"),
        "end": max(timestamps).isoformat(timespec="seconds"),
        **repo_identity(Path(cwd)),
        "branch": None if branch == DETACHED_HEAD else branch,
        "version": last_value(lines, "version"),
        "entrypoint": last_value(lines, "entrypoint"),
        "prompts": sum(map(is_typed_prompt, lines)),
        "models": dict(sorted(models.items())),
        "output_by_effort": output_by_effort(reply_lines),
        "cache_writes": cache_writes(reply_lines),
        "context": context_summary(replies),
        "recaches": recaches(replies),
        **cost_state_totals(cost_state),
        "tools": sorted_counts(tool_key(use["name"]) for _, use in uses),
        "subagents": sorted_counts(subagents),
    }


def append_summary(data_dir, summary):
    append(data_dir / SESSION_LOG, datetime.fromisoformat(summary["start"]), summary)


def log_session_end(event, data_dir):
    transcript_path = Path(event["transcript_path"])
    try:
        lines = read_jsonl(transcript_path)
    except FileNotFoundError:
        return
    summary = session_summary(transcript_path, lines)
    if summary is not None:
        append_summary(data_dir, summary)


def skill_uses_of(lines, agent):
    for line, use in tool_uses(lines):
        tool_input = use.get("input") if isinstance(use.get("input"), dict) else {}
        moment = utc_timestamp(line.get("timestamp"))
        if use["name"] == SKILL_TOOL and isinstance(tool_input.get("skill"), str) and moment is not None:
            yield moment, tool_input["skill"], agent


def skill_lines(transcript_path, lines, summary):
    uses = list(skill_uses_of(lines, None))
    for path, own in subagent_transcripts(subagents_dir_of(transcript_path)):
        uses += skill_uses_of(own, subagent_type(path))
    return [
        {
            "ts": moment.isoformat(timespec="seconds"),
            "skill": skill,
            "trigger": "model",
            "source": None,
            "repo": summary["repo"],
            "root": summary["root"],
            "agent": agent,
            "session_id": summary["session_id"],
        }
        for moment, skill, agent in sorted(uses, key=lambda use: use[0])
    ]


def logged_lines(log_dir):
    return [line for log in sorted(log_dir.glob("*.jsonl")) for line in read_jsonl(log)]


def logged_ends(data_dir):
    ends = {}
    for line in logged_lines(data_dir / SESSION_LOG):
        session_id, end = line.get("session_id"), utc_timestamp(line.get("end"))
        if isinstance(session_id, str) and end is not None:
            ends[session_id] = max(end, ends.get(session_id, end))
    return ends


def backfill(data_dir, projects_dir):
    ends = logged_ends(data_dir)
    sessions_with_skills = {line.get("session_id") for line in logged_lines(data_dir / SKILL_LOG)}
    added = {"sessions": 0, "skills": 0}
    for transcript_path in sorted(projects_dir.glob("*/*.jsonl")):
        try:
            lines = read_jsonl(transcript_path)
        except FileNotFoundError:
            continue
        summary = session_summary(transcript_path, lines)
        if summary is None:
            continue
        logged_end = ends.get(summary["session_id"])
        if logged_end is None or logged_end < datetime.fromisoformat(summary["end"]):
            append_summary(data_dir, summary)
            added["sessions"] += 1
        if summary["session_id"] not in sessions_with_skills:
            for line in skill_lines(transcript_path, lines, summary):
                append(data_dir / SKILL_LOG, datetime.fromisoformat(line["ts"]), line)
                added["skills"] += 1
    return added


def main():
    parser = argparse.ArgumentParser(
        description="Append a usage summary of each Claude Code session to the stats data. "
        "Without an option, reads a SessionEnd hook event on stdin."
    )
    parser.add_argument(
        "--backfill",
        action="store_true",
        help="summarise the sessions and skill uses of the local transcripts, skipping those already logged",
    )
    if parser.parse_args().backfill:
        added = backfill(DATA_DIR, PROJECTS_DIR)
        print(f"Added {added['sessions']} sessions and {added['skills']} skill uses to {DATA_DIR} from {PROJECTS_DIR}.")
    else:
        log_session_end(json.load(sys.stdin), DATA_DIR)


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"Claude usage not logged: {error!r}")
