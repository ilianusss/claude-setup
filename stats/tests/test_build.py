import io
import json
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timezone

from support import load, temporary_directory, write_jsonl

build = load("build")
forge = load("forge")

NOW = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)


def quietly(function, *args):
    with redirect_stderr(io.StringIO()) as stderr:
        result = function(*args)
    return result, stderr.getvalue()


class ReadSkillsTest(unittest.TestCase):
    def test_keeps_the_fields_the_page_reads_and_skips_invalid_lines_with_a_warning(self):
        log_dir = temporary_directory(self)
        write_jsonl(
            log_dir / "2026-12.jsonl",
            [
                {"ts": "2026-12-01T10:00:00+00:00", "skill": "x", "trigger": "model", "source": None, "repo": "github.com/me/app", "root": "/r", "agent": None, "session_id": "s1"},
                "{broken",
                {"ts": "2026-12-01T10:00:00+00:00"},
            ],
        )

        skills, warnings = quietly(build.read_skills, log_dir)

        self.assertEqual(skills, [{"ts": "2026-12-01T10:00:00+00:00", "skill": "x", "trigger": "model", "repo": "github.com/me/app", "root": "/r", "agent": None, "session": "s1"}])
        self.assertEqual(warnings.count("skipped"), 2)


class ReadSessionsTest(unittest.TestCase):
    def test_keeps_the_line_with_the_latest_end_of_a_session_logged_several_times(self):
        log_dir = temporary_directory(self)
        write_jsonl(
            log_dir / "2026-12.jsonl",
            [
                {"session_id": "s1", "start": "2026-12-01T10:00:00+00:00", "end": "2026-12-01T11:00:00+00:00", "prompts": 1},
                {"session_id": "s1", "start": "2026-12-01T10:00:00+00:00", "end": "2026-12-01T12:00:00+00:00", "prompts": 5},
                {"session_id": "s2", "start": "2026-12-01T09:00:00+00:00", "end": "2026-12-01T09:30:00+00:00", "prompts": 2},
            ],
        )

        sessions, _ = quietly(build.read_sessions, log_dir)

        self.assertEqual([(s["session_id"], s["prompts"]) for s in sessions], [("s2", 2), ("s1", 5)])

    def test_skips_a_line_that_is_not_a_session_summary_or_has_no_time_zone(self):
        log_dir = temporary_directory(self)
        write_jsonl(log_dir / "2026-12.jsonl", [{"session_id": "s1"}, {"session_id": "s2", "start": "2026-12-01T10:00:00", "end": "2026-12-01T11:00:00"}])

        sessions, warnings = quietly(build.read_sessions, log_dir)

        self.assertEqual((sessions, warnings.count("skipped")), ([], 2))

    def test_returns_nothing_without_a_log_folder(self):
        self.assertEqual(build.read_sessions(temporary_directory(self) / "missing"), [])


class ReadLimitsTest(unittest.TestCase):
    def test_keeps_both_windows_sorted_by_time_and_skips_a_point_without_a_weekly_window(self):
        log_dir = temporary_directory(self)
        write_jsonl(
            log_dir / "2026-12.jsonl",
            [
                {"ts": "2026-12-02T10:00:00+00:00", "seven_day": {"used_percentage": 12, "resets_at": 100}, "five_hour": None},
                {"ts": "2026-12-01T10:00:00+00:00", "seven_day": {"used_percentage": 10, "resets_at": 100}, "five_hour": {"used_percentage": 40, "resets_at": 50}},
                {"ts": "2026-12-01T11:00:00+00:00", "five_hour": {"used_percentage": 40, "resets_at": 50}},
            ],
        )

        limits, warnings = quietly(build.read_limits, log_dir)

        self.assertEqual(
            limits,
            [
                {"ts": "2026-12-01T10:00:00+00:00", "used": 10, "resetsAt": 100, "fiveHour": {"used": 40, "resetsAt": 50}},
                {"ts": "2026-12-02T10:00:00+00:00", "used": 12, "resetsAt": 100, "fiveHour": None},
            ],
        )
        self.assertEqual(warnings.count("skipped"), 1)


def pull_request(**overrides):
    pr = {
        "forge": "github",
        "repo": "github.com/rico/puff",
        "number": 1,
        "author": "ilianusss",
        "updatedAt": "2026-12-03T10:00:00Z",
        "reviews": [{"author": "rico", "state": "APPROVED", "submittedAt": "2026-12-02T10:00:00Z"}],
        "comments": [{"author": "ilianusss", "createdAt": "2026-12-02T09:00:00Z"}],
    }
    return {**pr, **overrides}


class MarkMineTest(unittest.TestCase):
    def test_marks_my_pull_requests_reviews_and_comments_with_the_login_of_their_host(self):
        prs = [pull_request(), pull_request(repo="gitlab.com/k/k", forge="gitlab", author="rico", reviews=[{"author": "ilianus", "state": "APPROVED", "submittedAt": "x"}])]

        marked = build.mark_mine(prs, {"github.com": "ilianusss", "gitlab.com": "ilianus"})

        self.assertEqual(
            [(pr["isMine"], [r["byMe"] for r in pr["reviews"]], [c["byMe"] for c in pr["comments"]]) for pr in marked],
            [(True, [False], [True]), (False, [True], [False])],
        )
        self.assertNotIn("author", json.dumps(marked))


class LoggedReposTest(unittest.TestCase):
    def test_keeps_the_repos_seen_in_the_skill_or_session_logs(self):
        logged = build.logged_repos(skills=[{"repo": "github.com/me/app"}, {"repo": None}], sessions=[{"repo": "gitlab.com/k/k"}])

        self.assertEqual(logged, {"github.com/me/app", "gitlab.com/k/k"})

    def test_drops_the_items_of_a_repo_never_logged_and_keeps_those_without_a_repo(self):
        items = [{"repo": "github.com/me/app"}, {"repo": "github.com/team/zb"}, {"repo": None}]

        self.assertEqual(build.only_logged(items, {"github.com/me/app"}), [{"repo": "github.com/me/app"}, {"repo": None}])


class RepoListTest(unittest.TestCase):
    def test_orders_the_repos_by_their_latest_activity_in_any_source(self):
        repos = build.repo_list(
            skills=[{"ts": "2026-12-01T10:00:00+00:00", "repo": "github.com/me/app"}, {"ts": "2026-12-07T10:00:00+00:00", "repo": None}],
            sessions=[{"end": "2026-12-05T10:00:00+00:00", "repo": "gitlab.cri.epita.fr/ing/t17"}],
            commits=[{"authoredAt": "2026-12-06T10:00:00+01:00", "repo": "github.com/me/app"}],
            pull_requests=[{"updatedAt": "2026-12-02T10:00:00Z", "repo": "gitlab.com/kesta-app/kesta"}],
        )

        self.assertEqual(
            repos,
            [
                {"key": "github.com/me/app", "name": "me/app", "host": "github.com", "forge": "github", "lastActivity": "2026-12-06T09:00:00+00:00"},
                {"key": "gitlab.cri.epita.fr/ing/t17", "name": "ing/t17", "host": "gitlab.cri.epita.fr", "forge": "gitlab", "lastActivity": "2026-12-05T10:00:00+00:00"},
                {"key": "gitlab.com/kesta-app/kesta", "name": "kesta-app/kesta", "host": "gitlab.com", "forge": "gitlab", "lastActivity": "2026-12-02T10:00:00+00:00"},
            ],
        )


class LoadGithubTest(unittest.TestCase):
    def test_falls_back_to_the_cached_data_with_a_warning_when_github_is_unavailable(self):
        cache_path = temporary_directory(self) / "github.json"
        cached = {"version": 2, "syncedAt": "2026-12-01T00:00:00Z", "login": "me", "pullRequests": []}
        forge.write_cache(cache_path, cached)

        def unavailable(query, variables):
            raise forge.ForgeUnavailable("gh is not installed")

        github, warnings = quietly(build.load_github, cache_path, unavailable, NOW)

        self.assertEqual(github, cached)
        self.assertIn("gh is not installed", warnings)

    def test_returns_nothing_when_github_is_unavailable_and_nothing_is_cached(self):
        def unavailable(query, variables):
            raise forge.ForgeUnavailable("gh is not installed")

        github, _ = quietly(build.load_github, temporary_directory(self) / "github.json", unavailable, NOW)

        self.assertIsNone(github)


if __name__ == "__main__":
    unittest.main()
