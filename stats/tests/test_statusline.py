import json
import unittest
from datetime import datetime, timezone

from support import load, read_jsonl, temporary_directory

statusline = load("statusline")

NOW = datetime(2026, 12, 4, 9, 30, tzinfo=timezone.utc)
WEEK_RESET = 1796619600
SESSION_RESET = 1796391000
PLAN_TEXT = "Plan: 5h 3% · week 70%, resets Mon 05:00"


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


class PlanTextTest(unittest.TestCase):
    def test_shows_both_windows_and_the_weekly_reset_in_the_given_time_zone(self):
        self.assertEqual(statusline.plan_text(status()["rate_limits"], timezone.utc), PLAN_TEXT)

    def test_shows_the_reset_minutes(self):
        text = statusline.plan_text(status(week_reset=SESSION_RESET)["rate_limits"], timezone.utc)

        self.assertEqual(text, "Plan: 5h 3% · week 70%, resets Fri 13:30")

    def test_rounds_a_fractional_percentage_down(self):
        text = statusline.plan_text(status(seven_day=70.9, five_hour=3.5)["rate_limits"], timezone.utc)

        self.assertEqual(text, PLAN_TEXT)

    def test_shows_only_the_weekly_window_when_the_session_window_is_absent(self):
        rate_limits = {"seven_day": {"used_percentage": 70, "resets_at": WEEK_RESET}}

        self.assertEqual(statusline.plan_text(rate_limits, timezone.utc), "Plan: week 70%, resets Mon 05:00")

    def test_shows_nothing_before_claude_code_reports_the_weekly_window(self):
        self.assertEqual(statusline.plan_text({}, timezone.utc), "")


class StatusLineTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = temporary_directory(self) / "data"

    def status_line(self, raw_stdin):
        return statusline.status_line(self.data_dir, raw_stdin, NOW, timezone.utc)

    def test_records_the_point_and_shows_the_plan(self):
        self.assertEqual(self.status_line(json.dumps(status())), PLAN_TEXT)
        self.assertEqual(len(read_jsonl(self.data_dir / "claude-limits")), 1)

    def test_shows_nothing_and_records_nothing_when_stdin_is_not_json(self):
        self.assertEqual(self.status_line("not json"), "")
        self.assertFalse(self.data_dir.exists())

    def test_still_shows_the_plan_when_the_log_cannot_be_written(self):
        self.data_dir.mkdir()
        (self.data_dir / "claude-limits").write_text("", encoding="utf-8")

        self.assertEqual(self.status_line(json.dumps(status())), PLAN_TEXT)


if __name__ == "__main__":
    unittest.main()
