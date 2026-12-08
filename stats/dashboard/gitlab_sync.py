"""Keeps a local copy of the GitLab merge requests I authored or was asked to review, per host, fetched with glab."""

from __future__ import annotations

import sys
from datetime import datetime, timedelta
from typing import Callable

from forge import ForgeUnavailable, GraphqlCli, RunQuery, login_of, merge_pull_requests, parse_timestamp, timestamp

CACHE_VERSION = 1
GITLAB_HOST_MARK = "gitlab"
UPDATED_OVERLAP = timedelta(days=1)
MERGE_REQUEST_LISTS = ("authoredMergeRequests", "reviewRequestedMergeRequests")
APPROVAL_NOTE = "approved this merge request"
CHANGES_REQUESTED_NOTE = "requested changes"

# 20 merge requests with 100 notes each keep a page under GitLab's query complexity limit.
MERGE_REQUESTS_QUERY = """
query($cursor: String, $updatedAfter: Time) {
  currentUser {
    username
    mergeRequests: LIST(first: 20, after: $cursor, updatedAfter: $updatedAfter, sort: UPDATED_DESC) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid title draft state createdAt mergedAt closedAt updatedAt webUrl sourceBranch targetBranch
        project { fullPath }
        author { username }
        diffStatsSummary { additions deletions fileCount }
        headPipeline { status }
        notes(first: 100) { nodes { system body createdAt author { username } } }
      }
    }
  }
}
"""


def glab(host: str) -> GraphqlCli:
    return GraphqlCli(["glab", "api", "graphql", "--hostname", host])


def merge_request_state(node: dict) -> str:
    if node["state"] == "opened":
        return "draft" if node["draft"] else "open"
    return node["state"]


def review_state(note: dict) -> str | None:
    if not note["system"]:
        return None
    if note["body"].startswith(APPROVAL_NOTE):
        return "APPROVED"
    if note["body"].startswith(CHANGES_REQUESTED_NOTE):
        return "CHANGES_REQUESTED"
    return None


def normalise_merge_request(node: dict, host: str) -> dict:
    stats = node["diffStatsSummary"] or {}
    notes = node["notes"]["nodes"]
    return {
        "forge": "gitlab",
        "repo": f"{host}/{node['project']['fullPath']}",
        "number": int(node["iid"]),
        "url": node["webUrl"],
        "title": node["title"],
        "author": login_of(node["author"]),
        "headRef": node["sourceBranch"],
        "baseRef": node["targetBranch"],
        "state": merge_request_state(node),
        "createdAt": node["createdAt"],
        "mergedAt": node["mergedAt"],
        "closedAt": node["closedAt"],
        "updatedAt": node["updatedAt"],
        "additions": stats.get("additions", 0),
        "deletions": stats.get("deletions", 0),
        "changedFiles": stats.get("fileCount", 0),
        "checks": node["headPipeline"]["status"] if node["headPipeline"] else None,
        "reviews": [
            {"author": login_of(note["author"]), "state": review_state(note), "submittedAt": note["createdAt"]}
            for note in notes
            if review_state(note)
        ],
        "comments": [{"author": login_of(note["author"]), "createdAt": note["createdAt"]} for note in notes if not note["system"]],
    }


def fetch_list(host: str, merge_request_list: str, updated_after: str | None, run_query: RunQuery) -> tuple[str, list[dict]]:
    query = MERGE_REQUESTS_QUERY.replace("LIST", merge_request_list)
    merge_requests: list[dict] = []
    cursor = None
    while True:
        user = run_query(query, {"cursor": cursor, "updatedAfter": updated_after})["currentUser"]
        connection = user["mergeRequests"]
        merge_requests += [normalise_merge_request(node, host) for node in connection["nodes"]]
        if not connection["pageInfo"]["hasNextPage"]:
            return user["username"], merge_requests
        cursor = connection["pageInfo"]["endCursor"]


def sync_host(host: str, cached: dict | None, run_query: RunQuery, now: datetime) -> dict:
    updated_after = timestamp(parse_timestamp(cached["syncedAt"]) - UPDATED_OVERLAP) if cached else None
    pull_requests = cached["pullRequests"] if cached else []
    login = None
    for merge_request_list in MERGE_REQUEST_LISTS:
        login, fetched = fetch_list(host, merge_request_list, updated_after, run_query)
        pull_requests = merge_pull_requests(pull_requests, fetched)
    return {"syncedAt": timestamp(now), "login": login, "pullRequests": pull_requests}


def sync(cache: dict | None, hosts: list[str], query_for: Callable[[str], RunQuery], now: datetime) -> dict:
    cached_hosts = cache["hosts"] if cache else {}
    synced = {}
    for host in hosts:
        try:
            synced[host] = sync_host(host, cached_hosts.get(host), query_for(host), now)
        except ForgeUnavailable as error:
            fallback = "showing its cached merge requests" if host in cached_hosts else "no merge requests for it"
            print(f"⚠ GitLab {host} not synced ({error}): {fallback}", file=sys.stderr)
            if host in cached_hosts:
                synced[host] = cached_hosts[host]
    return {"version": CACHE_VERSION, "hosts": synced}


def gitlab_hosts(repos: list[str | None]) -> list[str]:
    return sorted({repo.split("/", 1)[0] for repo in repos if repo and GITLAB_HOST_MARK in repo.split("/", 1)[0]})
