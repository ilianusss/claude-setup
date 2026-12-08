import json
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
SKILL_LOG = "skill-usage"
SESSION_LOG = "claude-usage"
LIMITS_LOG = "claude-limits"


def read_jsonl(path):
    lines = []
    with open(path, encoding="utf-8", errors="replace") as log:
        for raw in log:
            try:
                line = json.loads(raw)
            except ValueError:
                continue
            if isinstance(line, dict):
                lines.append(line)
    return lines


def month_log(directory, moment):
    return directory / f"{moment:%Y-%m}.jsonl"


def append(directory, moment, line):
    directory.mkdir(parents=True, exist_ok=True)
    with open(month_log(directory, moment), "a", encoding="utf-8") as log:
        log.write(json.dumps(line) + "\n")
