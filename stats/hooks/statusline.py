#!/usr/bin/env python3
import json
import sys
from datetime import datetime, timezone

from store import DATA_DIR, LIMITS_LOG, append, month_log, read_jsonl

WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def plan_window(rate_limits, name):
    window = rate_limits.get(name) if isinstance(rate_limits, dict) else None
    if not isinstance(window, dict):
        return None
    used, resets_at = window.get("used_percentage"), window.get("resets_at")
    if isinstance(used, bool) or not isinstance(used, (int, float)) or isinstance(resets_at, bool) or not isinstance(resets_at, int):
        return None
    return {"used_percentage": used, "resets_at": resets_at}


def plan_point(status, now):
    rate_limits = status.get("rate_limits") if isinstance(status, dict) else None
    seven_day = plan_window(rate_limits, "seven_day")
    if seven_day is None:
        return None
    return {"ts": now.isoformat(), "seven_day": seven_day, "five_hour": plan_window(rate_limits, "five_hour")}


def whole_points(point):
    def key(name):
        window = plan_window(point, name)
        return (int(window["used_percentage"]), window["resets_at"]) if window else None

    return key("seven_day"), key("five_hour")


def last_point(log):
    try:
        lines = read_jsonl(log)
    except FileNotFoundError:
        return None
    return lines[-1] if lines else None


def record(data_dir, status, now):
    point = plan_point(status, now)
    if point is None:
        return
    log_dir = data_dir / LIMITS_LOG
    last = last_point(month_log(log_dir, now))
    if last is not None and whole_points(last) == whole_points(point):
        return
    append(log_dir, now, point)


def reset_text(resets_at, tz):
    moment = datetime.fromtimestamp(resets_at, tz)
    return f"{WEEKDAYS[moment.weekday()]} {moment:%H:%M}"


def plan_text(rate_limits, tz):
    seven_day = plan_window(rate_limits, "seven_day")
    if seven_day is None:
        return ""
    five_hour = plan_window(rate_limits, "five_hour")
    session = f"5h {int(five_hour['used_percentage'])}% · " if five_hour else ""
    return f"Plan: {session}week {int(seven_day['used_percentage'])}%, resets {reset_text(seven_day['resets_at'], tz)}"


def status_line(data_dir, raw_stdin, now, tz):
    try:
        status = json.loads(raw_stdin)
    except ValueError:
        return ""
    try:
        record(data_dir, status, now)
    except OSError as error:
        print(f"Plan usage not recorded: {error}", file=sys.stderr)
    return plan_text(status.get("rate_limits") if isinstance(status, dict) else None, tz)


def main():
    now = datetime.now(timezone.utc)
    print(status_line(DATA_DIR, sys.stdin.read(), now, now.astimezone().tzinfo))


if __name__ == "__main__":
    main()
