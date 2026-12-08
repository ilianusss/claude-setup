import io
import json
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timezone

from support import load, temporary_directory

forge = load("forge")
github_sync = load("github_sync")

NOW = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)


def pull_request_node(**overrides):
    node = {
        "number": 12,
        "url": "https://github.com/ricoleabricot/puff/pull/12",
        "repository": {"nameWithOwner": "ricoleabricot/puff"},
        "title": "feat: add the parser",
        "isDraft": False,
        "state": "MERGED",
        "createdAt": "2026-11-27T09:24:38Z",
        "mergedAt": "2026-11-28T10:00:00Z",
        "closedAt": "2026-11-28T10:00:00Z",
        "updatedAt": "2026-11-28T10:00:01Z",
        "author": {"login": "ilianusss"},
        "headRefName": "feat/parser",
        "baseRefName": "main",
        "additions": 633,
        "deletions": 2,
        "changedFiles": 4,
        "statusCheckRollup": {"state": "SUCCESS"},
        "reviews": {"nodes": [{"author": {"login": "rico"}, "state": "APPROVED", "submittedAt": "2026-11-27T13:16:41Z"}]},
        "comments": {"nodes": [{"author": {"login": "rico"}, "createdAt": "2026-11-27T12:00:00Z"}]},
        "reviewThreads": {"nodes": [{"comments": {"nodes": [{"author": {"login": "ilianusss"}, "createdAt": "2026-11-27T13:10:00Z"}]}}]},
    }
    return {**node, **overrides}


class NormalisePullRequestTest(unittest.TestCase):
    def test_keeps_the_fields_the_dashboard_reads_and_drops_every_body(self):
        self.assertEqual(
            github_sync.normalise_pull_request(pull_request_node()),
            {
                "forge": "github",
                "repo": "github.com/ricoleabricot/puff",
                "number": 12,
                "url": "https://github.com/ricoleabricot/puff/pull/12",
                "title": "feat: add the parser",
                "author": "ilianusss",
                "headRef": "feat/parser",
                "baseRef": "main",
                "state": "merged",
                "createdAt": "2026-11-27T09:24:38Z",
                "mergedAt": "2026-11-28T10:00:00Z",
                "closedAt": "2026-11-28T10:00:00Z",
                "updatedAt": "2026-11-28T10:00:01Z",
                "additions": 633,
                "deletions": 2,
                "changedFiles": 4,
                "checks": "SUCCESS",
                "reviews": [{"author": "rico", "state": "APPROVED", "submittedAt": "2026-11-27T13:16:41Z"}],
                "comments": [
                    {"author": "rico", "createdAt": "2026-11-27T12:00:00Z"},
                    {"author": "ilianusss", "createdAt": "2026-11-27T13:10:00Z"},
                ],
            },
        )

    def test_calls_an_open_draft_pull_request_a_draft(self):
        node = pull_request_node(state="OPEN", isDraft=True, mergedAt=None, closedAt=None)

        self.assertEqual(github_sync.normalise_pull_request(node)["state"], "draft")

    def test_calls_a_pull_request_closed_without_merge_closed(self):
        self.assertEqual(github_sync.normalise_pull_request(pull_request_node(state="CLOSED", mergedAt=None))["state"], "closed")

    def test_leaves_out_a_review_still_pending(self):
        node = pull_request_node(reviews={"nodes": [{"author": {"login": "rico"}, "state": "PENDING", "submittedAt": None}]})

        self.assertEqual(github_sync.normalise_pull_request(node)["reviews"], [])

    def test_keeps_a_deleted_account_as_no_author(self):
        self.assertIsNone(github_sync.normalise_pull_request(pull_request_node(author=None))["author"])


def search_query(pages):
    """A stand-in for gh: answers the viewer query, then serves the search pages in order, recording each call."""
    calls = []

    def run_query(query, variables):
        calls.append((query, variables))
        if "viewer" in query:
            return {"viewer": {"login": "ilianusss"}}
        page = int(variables.get("cursor") or 0)
        has_next = page + 1 < len(pages)
        return {"search": {"pageInfo": {"hasNextPage": has_next, "endCursor": str(page + 1) if has_next else None}, "nodes": pages[page]}}

    return run_query, calls


class SyncTest(unittest.TestCase):
    def test_reads_every_page_of_the_pull_requests_involving_me(self):
        run_query, calls = search_query([[pull_request_node(number=1)], [pull_request_node(number=2)]])

        synced = github_sync.sync(None, run_query, NOW)

        self.assertEqual([pr["number"] for pr in synced["pullRequests"]], [1, 2])
        self.assertEqual((synced["login"], synced["syncedAt"]), ("ilianusss", "2026-12-08T12:00:00Z"))
        self.assertEqual(calls[1][1]["search"], "is:pr involves:ilianusss sort:updated-desc")

    def test_asks_only_for_the_pull_requests_updated_since_a_day_before_the_last_sync(self):
        run_query, calls = search_query([[]])
        cache = {"version": github_sync.CACHE_VERSION, "syncedAt": "2026-12-05T08:00:00Z", "login": "ilianusss", "pullRequests": []}

        github_sync.sync(cache, run_query, NOW)

        self.assertEqual(calls[-1][1]["search"], "is:pr involves:ilianusss sort:updated-desc updated:>=2026-12-04T08:00:00Z")

    def test_replaces_a_cached_pull_request_with_its_fetched_version_and_keeps_the_others(self):
        cached = [
            github_sync.normalise_pull_request(pull_request_node(number=1, title="old")),
            github_sync.normalise_pull_request(pull_request_node(number=2)),
        ]
        cache = {"version": github_sync.CACHE_VERSION, "syncedAt": "2026-12-05T08:00:00Z", "login": "ilianusss", "pullRequests": cached}
        run_query, _ = search_query([[pull_request_node(number=1, title="new")]])

        synced = github_sync.sync(cache, run_query, NOW)

        self.assertEqual(sorted((pr["number"], pr["title"]) for pr in synced["pullRequests"]), [(1, "new"), (2, "feat: add the parser")])

    def test_skips_a_search_result_that_is_not_a_pull_request(self):
        run_query, _ = search_query([[{}, pull_request_node(number=3)]])

        self.assertEqual([pr["number"] for pr in github_sync.sync(None, run_query, NOW)["pullRequests"]], [3])


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.path = temporary_directory(self) / "cache" / "github.json"

    def read(self, version=1):
        with redirect_stderr(io.StringIO()) as stderr:
            cache = forge.read_cache(self.path, version)
        return cache, stderr.getvalue()

    def test_returns_nothing_without_a_cache_file(self):
        self.assertEqual(self.read(), (None, ""))

    def test_returns_nothing_for_a_corrupt_cache_file_with_a_warning(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{")

        cache, warning = self.read()

        self.assertIsNone(cache)
        self.assertIn("unreadable", warning)

    def test_returns_nothing_for_a_cache_of_another_version(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({"version": 0}))

        self.assertIsNone(self.read()[0])

    def test_reads_back_a_cache_it_wrote(self):
        forge.write_cache(self.path, {"version": 1, "syncedAt": "x"})

        self.assertEqual(self.read()[0], {"version": 1, "syncedAt": "x"})


if __name__ == "__main__":
    unittest.main()
