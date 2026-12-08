"""Keeps a local copy of the GitHub pull requests I authored, reviewed or commented on, fetched with gh."""

from __future__ import annotations

from datetime import datetime, timedelta

from forge import GraphqlCli, RunQuery, login_of, merge_pull_requests, parse_timestamp, timestamp

HOST = "github.com"
CACHE_VERSION = 2
PAGE_SIZE = 25
# GitHub search compares updated dates at a coarser grain than the sync time, so each sync looks a day further back.
UPDATED_OVERLAP = timedelta(days=1)

VIEWER_QUERY = "query { viewer { login } }"

# 25 pull requests with their nested lists stay well within the GraphQL API's 10 second timeout.
SEARCH_QUERY = """
query($search: String!, $cursor: String) {
  search(query: $search, type: ISSUE, first: 25, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        number url title isDraft state createdAt mergedAt closedAt updatedAt
        repository { nameWithOwner }
        author { login }
        headRefName baseRefName additions deletions changedFiles
        statusCheckRollup { state }
        reviews(first: 100) { nodes { author { login } state submittedAt } }
        comments(first: 100) { nodes { author { login } createdAt } }
        reviewThreads(first: 50) { nodes { comments(first: 50) { nodes { author { login } createdAt } } } }
      }
    }
  }
}
"""


def gh() -> GraphqlCli:
    return GraphqlCli(["gh", "api", "graphql"])


def pull_request_state(node: dict) -> str:
    if node["state"] == "OPEN":
        return "draft" if node["isDraft"] else "open"
    return node["state"].lower()


def comment(node: dict) -> dict:
    return {"author": login_of(node["author"]), "createdAt": node["createdAt"]}


def normalise_pull_request(node: dict) -> dict:
    return {
        "forge": "github",
        "repo": f"{HOST}/{node['repository']['nameWithOwner']}",
        "number": node["number"],
        "url": node["url"],
        "title": node["title"],
        "author": login_of(node["author"]),
        "headRef": node["headRefName"],
        "baseRef": node["baseRefName"],
        "state": pull_request_state(node),
        "createdAt": node["createdAt"],
        "mergedAt": node["mergedAt"],
        "closedAt": node["closedAt"],
        "updatedAt": node["updatedAt"],
        "additions": node["additions"],
        "deletions": node["deletions"],
        "changedFiles": node["changedFiles"],
        "checks": node["statusCheckRollup"]["state"] if node["statusCheckRollup"] else None,
        "reviews": [
            {"author": login_of(review["author"]), "state": review["state"], "submittedAt": review["submittedAt"]}
            for review in node["reviews"]["nodes"]
            if review["submittedAt"]
        ],
        "comments": [comment(entry) for entry in node["comments"]["nodes"]]
        + [comment(entry) for thread in node["reviewThreads"]["nodes"] for entry in thread["comments"]["nodes"]],
    }


def search_terms(login: str, since: str | None) -> str:
    # Sorted by update, a pull request updated mid-sync moves to the first page and shifts another one past the cursor.
    terms = f"is:pr involves:{login} sort:created-asc"
    return f"{terms} updated:>={since}" if since else terms


def fetch_pull_requests(search: str, run_query: RunQuery) -> list[dict]:
    pull_requests: list[dict] = []
    cursor = None
    while True:
        connection = run_query(SEARCH_QUERY, {"search": search, "cursor": cursor})["search"]
        pull_requests += [normalise_pull_request(node) for node in connection["nodes"] if "number" in node]
        if not connection["pageInfo"]["hasNextPage"]:
            return pull_requests
        cursor = connection["pageInfo"]["endCursor"]


def sync(cache: dict | None, run_query: RunQuery, now: datetime) -> dict:
    login = run_query(VIEWER_QUERY, {})["viewer"]["login"]
    previous = cache if cache and cache.get("login") == login else None
    since = timestamp(parse_timestamp(previous["syncedAt"]) - UPDATED_OVERLAP) if previous else None
    fetched = fetch_pull_requests(search_terms(login, since), run_query)
    cached = previous["pullRequests"] if previous else []
    return {"version": CACHE_VERSION, "syncedAt": timestamp(now), "login": login, "pullRequests": merge_pull_requests(cached, fetched)}
