import io
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timezone

from support import load

forge = load("forge")
gitlab_sync = load("gitlab_sync")

NOW = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
HOST = "gitlab.cri.epita.fr"


def note(body, author="thomas", system=True, created_at="2026-12-02T14:26:00+01:00"):
    return {"system": system, "body": body, "createdAt": created_at, "author": {"username": author}}


def merge_request_node(**overrides):
    node = {
        "iid": "10",
        "title": "feat: otelpgw tracing",
        "draft": False,
        "state": "merged",
        "createdAt": "2026-12-02T14:25:06+01:00",
        "mergedAt": "2026-12-02T14:28:35+01:00",
        "closedAt": None,
        "updatedAt": "2026-12-02T14:28:35+01:00",
        "webUrl": "https://gitlab.cri.epita.fr/ing/obs/t17/-/merge_requests/10",
        "sourceBranch": "feat/tracing",
        "targetBranch": "main",
        "project": {"fullPath": "ing/obs/t17"},
        "author": {"username": "iliane.formet"},
        "diffStatsSummary": {"additions": 38, "deletions": 5, "fileCount": 7},
        "headPipeline": {"status": "SUCCESS"},
        "notes": {
            "nodes": [
                note("assigned to @iliane.formet", author="iliane.formet"),
                note("approved this merge request", created_at="2026-12-02T14:27:00+01:00"),
                note("requested changes", author="ronan", created_at="2026-12-02T14:26:30+01:00"),
                note("Looks good, one nit", system=False, created_at="2026-12-02T14:26:10+01:00"),
            ]
        },
    }
    return {**node, **overrides}


class NormaliseMergeRequestTest(unittest.TestCase):
    def test_keeps_the_fields_the_dashboard_reads_in_the_pull_request_shape(self):
        self.assertEqual(
            gitlab_sync.normalise_merge_request(merge_request_node(), HOST),
            {
                "forge": "gitlab",
                "repo": "gitlab.cri.epita.fr/ing/obs/t17",
                "number": 10,
                "url": "https://gitlab.cri.epita.fr/ing/obs/t17/-/merge_requests/10",
                "title": "feat: otelpgw tracing",
                "author": "iliane.formet",
                "headRef": "feat/tracing",
                "baseRef": "main",
                "state": "merged",
                "createdAt": "2026-12-02T14:25:06+01:00",
                "mergedAt": "2026-12-02T14:28:35+01:00",
                "closedAt": None,
                "updatedAt": "2026-12-02T14:28:35+01:00",
                "additions": 38,
                "deletions": 5,
                "changedFiles": 7,
                "checks": "SUCCESS",
                "reviews": [
                    {"author": "thomas", "state": "APPROVED", "submittedAt": "2026-12-02T14:27:00+01:00"},
                    {"author": "ronan", "state": "CHANGES_REQUESTED", "submittedAt": "2026-12-02T14:26:30+01:00"},
                ],
                "comments": [{"author": "thomas", "createdAt": "2026-12-02T14:26:10+01:00"}],
            },
        )

    def test_calls_an_opened_draft_a_draft_and_an_opened_one_open(self):
        states = [
            gitlab_sync.normalise_merge_request(merge_request_node(state="opened", draft=draft, mergedAt=None), HOST)["state"]
            for draft in (True, False)
        ]

        self.assertEqual(states, ["draft", "open"])

    def test_counts_no_line_when_gitlab_has_no_diff_stats(self):
        normalised = gitlab_sync.normalise_merge_request(merge_request_node(diffStatsSummary=None, headPipeline=None), HOST)

        self.assertEqual((normalised["additions"], normalised["deletions"], normalised["changedFiles"], normalised["checks"]), (0, 0, 0, None))


def gitlab_query(authored, review_requested, login="iliane.formet"):
    """A stand-in for glab on one host: serves one page per merge request list, recording each call."""
    calls = []

    def run_query(query, variables):
        calls.append((query, variables))
        nodes = review_requested if "reviewRequestedMergeRequests" in query else authored
        page = {"pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": nodes}
        return {"currentUser": {"username": login, "mergeRequests": page}}

    return run_query, calls


class SyncHostTest(unittest.TestCase):
    def test_keeps_each_merge_request_once_from_both_lists(self):
        run_query, _ = gitlab_query([merge_request_node(iid="1")], [merge_request_node(iid="1"), merge_request_node(iid="2")])

        entry = gitlab_sync.sync_host(HOST, None, run_query, NOW)

        self.assertEqual(sorted(pr["number"] for pr in entry["pullRequests"]), [1, 2])
        self.assertEqual((entry["login"], entry["syncedAt"]), ("iliane.formet", "2026-12-08T12:00:00Z"))

    def test_asks_for_every_merge_request_on_the_first_sync(self):
        run_query, calls = gitlab_query([], [])

        gitlab_sync.sync_host(HOST, None, run_query, NOW)

        self.assertEqual([variables.get("updatedAfter") for _, variables in calls], [None, None])

    def test_asks_only_for_the_merge_requests_updated_since_a_day_before_the_last_sync(self):
        run_query, calls = gitlab_query([merge_request_node(iid="3")], [])
        cached = {"syncedAt": "2026-12-05T08:00:00Z", "login": "iliane.formet", "pullRequests": [gitlab_sync.normalise_merge_request(merge_request_node(iid="1"), HOST)]}

        entry = gitlab_sync.sync_host(HOST, cached, run_query, NOW)

        self.assertEqual([variables["updatedAfter"] for _, variables in calls], ["2026-12-04T08:00:00Z"] * 2)
        self.assertEqual(sorted(pr["number"] for pr in entry["pullRequests"]), [1, 3])


class SyncTest(unittest.TestCase):
    def test_keeps_the_cached_merge_requests_of_a_host_that_cannot_be_reached_with_a_warning(self):
        cached_entry = {"syncedAt": "2026-12-05T08:00:00Z", "login": "me", "pullRequests": []}
        cache = {"version": gitlab_sync.CACHE_VERSION, "hosts": {HOST: cached_entry}}

        def unreachable(query, variables):
            raise forge.ForgeUnavailable("none of the git remotes configured for this repository points to a known GitLab host")

        with redirect_stderr(io.StringIO()) as stderr:
            synced = gitlab_sync.sync(cache, [HOST], lambda host: unreachable, NOW)

        self.assertEqual(synced["hosts"], {HOST: cached_entry})
        self.assertIn(HOST, stderr.getvalue())

    def test_syncs_every_host_apart(self):
        run_query, _ = gitlab_query([merge_request_node()], [])

        synced = gitlab_sync.sync(None, ["gitlab.com", HOST], lambda host: run_query, NOW)

        self.assertEqual(sorted(synced["hosts"]), ["gitlab.com", HOST])
        self.assertEqual(synced["hosts"]["gitlab.com"]["pullRequests"][0]["repo"], "gitlab.com/ing/obs/t17")


class GitlabHostsTest(unittest.TestCase):
    def test_keeps_the_gitlab_hosts_of_the_repos_once_each(self):
        repos = ["gitlab.com/kesta-app/kesta", "github.com/me/app", None, "gitlab.cri.epita.fr/ing/t17", "gitlab.com/other/repo", "bitbucket.org/x/y"]

        self.assertEqual(gitlab_sync.gitlab_hosts(repos), ["gitlab.com", "gitlab.cri.epita.fr"])


if __name__ == "__main__":
    unittest.main()
