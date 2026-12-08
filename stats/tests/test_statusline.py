import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timezone

from support import load, read_jsonl, temporary_directory

statusline = load("statusline")

NOW = datetime(2026, 12, 4, 9, 30, tzinfo=timezone.utc)
WEEK_RESET = 1796619600
SESSION_RESET = 1796391000


def status(seven_day=70, five_hour=3, week_reset=WEEK_RESET, session_reset=SESSION_RESET):
    return {
        "session_id": "11111111-2222-3333-4444-555555555555",
        "rate_limits": {
            "five_hour": {"used_percentage": five_hour, "resets_at": session_reset},
            "seven_day": {"used_percentage": seven_day, "resets_at": week_reset},
        },
    }


class RecordTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = temporary_directory(self) / "data"

    def record(self, point_status):
        statusline.record(self.data_dir, point_status, NOW)

    def logged(self):
        return read_jsonl(self.data_dir / "claude-limits")

    def test_writes_the_first_point_to_the_log_of_the_month(self):
        self.record(status())

        self.assertEqual(
            self.logged(),
            [
                {
                    "ts": "2026-12-04T09:30:00+00:00",
                    "seven_day": {"used_percentage": 70, "resets_at": WEEK_RESET},
                    "five_hour": {"used_percentage": 3, "resets_at": SESSION_RESET},
                }
            ],
        )

    def test_writes_nothing_when_neither_window_moved_a_whole_percent(self):
        self.record(status(seven_day=70.2, five_hour=3.1))
        self.record(status(seven_day=70.9, five_hour=3.8))

        self.assertEqual(len(self.logged()), 1)

    def test_appends_a_point_when_the_weekly_percentage_changes(self):
        self.record(status(seven_day=70))
        self.record(status(seven_day=71))

        self.assertEqual([line["seven_day"]["used_percentage"] for line in self.logged()], [70, 71])

    def test_appends_a_point_when_only_the_five_hour_percentage_changes(self):
        self.record(status(five_hour=3))
        self.record(status(five_hour=9))

        self.assertEqual([line["five_hour"]["used_percentage"] for line in self.logged()], [3, 9])

    def test_appends_a_point_when_the_five_hour_window_resets_at_the_same_percentage(self):
        self.record(status(five_hour=0))
        self.record(status(five_hour=0, session_reset=SESSION_RESET + 5 * 3600))

        self.assertEqual(len(self.logged()), 2)

    def test_appends_a_point_when_the_week_resets_even_at_the_same_percentage(self):
        self.record(status(seven_day=0))
        self.record(status(seven_day=0, week_reset=WEEK_RESET + 7 * 24 * 3600))

        self.assertEqual(len(self.logged()), 2)

    def test_appends_a_point_after_a_last_line_that_is_corrupt(self):
        log = self.data_dir / "claude-limits" / "2026-12.jsonl"
        log.parent.mkdir(parents=True)
        log.write_text(json.dumps({"seven_day": {"used_percentage": "seventy"}}) + "\n", encoding="utf-8")

        self.record(status(seven_day=70))

        self.assertEqual(self.logged()[-1]["seven_day"]["used_percentage"], 70)

    def test_writes_nothing_when_the_status_has_no_weekly_window(self):
        self.record({"session_id": "s1"})

        self.assertEqual(self.logged(), [])

    def test_writes_nothing_when_the_weekly_window_is_malformed(self):
        self.record({"rate_limits": {"seven_day": {"used_percentage": "70", "resets_at": WEEK_RESET}}})

        self.assertEqual(self.logged(), [])


class RecordStatusTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = temporary_directory(self) / "data"

    def record_status(self, raw_stdin):
        stdout, stderr = io.StringIO(), io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            statusline.record_status(self.data_dir, raw_stdin, NOW)
        return stdout.getvalue(), stderr.getvalue()

    def test_records_the_point_and_prints_nothing(self):
        stdout, _ = self.record_status(json.dumps(status()))

        self.assertEqual(stdout, "")
        self.assertEqual(len(read_jsonl(self.data_dir / "claude-limits")), 1)

    def test_records_nothing_when_stdin_is_not_json(self):
        stdout, _ = self.record_status("not json")

        self.assertEqual(stdout, "")
        self.assertFalse(self.data_dir.exists())

    def test_reports_on_stderr_when_the_log_cannot_be_written(self):
        self.data_dir.mkdir()
        (self.data_dir / "claude-limits").write_text("", encoding="utf-8")

        stdout, stderr = self.record_status(json.dumps(status()))

        self.assertEqual(stdout, "")
        self.assertIn("Plan usage not recorded", stderr)


if __name__ == "__main__":
    unittest.main()
