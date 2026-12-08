import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadScripts } from "./scripts.mjs";

const { CodeStats, Stats } = loadScripts(["stats.js", "code-stats.js"], ["CodeStats", "Stats"]);

function rawPr(overrides = {}) {
  return {
    forge: "github",
    repo: "github.com/me/app",
    number: 1,
    url: "https://github.com/me/app/pull/1",
    title: "feat: add the parser",
    isMine: true,
    headRef: "feat/parser",
    state: "merged",
    createdAt: "2026-12-01T10:00:00Z",
    mergedAt: "2026-12-01T16:00:00Z",
    closedAt: "2026-12-01T16:00:00Z",
    additions: 100,
    deletions: 20,
    checks: "SUCCESS",
    reviews: [{ byMe: false, state: "APPROVED", submittedAt: "2026-12-01T12:00:00Z" }],
    comments: [{ byMe: false, createdAt: "2026-12-01T11:00:00Z" }],
    ...overrides,
  };
}

function rawCommit(overrides = {}) {
  return { sha: "a1", repo: "github.com/me/app", authoredAt: "2026-12-01T09:00:00+00:00", additions: 10, deletions: 2, ...overrides };
}

const activityOf = (prs, commits = []) => CodeStats.activity(prs.map(CodeStats.toPullRequest), commits.map(CodeStats.toCommit));

describe("prType", () => {
  it("reads the conventional keyword of the title", () => {
    assert.deepEqual(["fix(api)!: drop v1", "chore: bump", "Add stuff"].map(CodeStats.prType), ["fix", "chore", "other"]);
  });

  it("reads the keyword after a bracketed scope prefix", () => {
    assert.equal(CodeStats.prType("[frontend] feat(profile): show the badges"), "feat");
  });
});

describe("toPullRequest", () => {
  it("measures the time to the first review by someone else and to the merge", () => {
    const pr = CodeStats.toPullRequest(
      rawPr({ reviews: [{ byMe: true, state: "COMMENTED", submittedAt: "2026-12-01T10:30:00Z" }, { byMe: false, state: "APPROVED", submittedAt: "2026-12-01T12:00:00Z" }] }),
    );
    assert.deepEqual([pr.id, pr.toFirstReviewMs, pr.toMergeMs, pr.isApproved, pr.commentCount], ["github.com/me/app#1", 2 * 3600000, 6 * 3600000, true, 1]);
  });

  it("does not count my own approval", () => {
    assert.equal(CodeStats.toPullRequest(rawPr({ reviews: [{ byMe: true, state: "APPROVED", submittedAt: "2026-12-01T12:00:00Z" }] })).isApproved, false);
  });
});

describe("activity", () => {
  it("counts the opening, merge and closing of my pull requests only", () => {
    const activity = activityOf([rawPr(), rawPr({ number: 2, isMine: false }), rawPr({ number: 3, state: "closed", mergedAt: null })]);
    assert.deepEqual([activity.opened.length, activity.merged.length, activity.closed.length], [2, 1, 1]);
  });

  it("counts my reviews on the pull requests of others only, and my comments anywhere", () => {
    const mine = { byMe: true, state: "APPROVED", submittedAt: "2026-12-02T10:00:00Z" };
    const comment = { byMe: true, createdAt: "2026-12-02T10:00:00Z" };
    const activity = activityOf([rawPr({ reviews: [mine], comments: [comment] }), rawPr({ number: 2, isMine: false, reviews: [mine, { ...mine, byMe: false }], comments: [comment] })]);
    assert.deepEqual([activity.reviews.length, activity.reviews[0].state, activity.comments.length], [1, "APPROVED", 2]);
  });

  it("dates each commit and keeps its repo and lines", () => {
    const [commit] = activityOf([], [rawCommit({ authoredAt: "2026-12-01T23:30:00-02:00" })]).commits;
    assert.deepEqual([commit.day, commit.hour, commit.repo, commit.additions], ["2026-12-02", 1, "github.com/me/app", 10]);
  });

  it("slices every kind of event by range and by repo", () => {
    const activity = activityOf([rawPr(), rawPr({ number: 2, repo: "gitlab.com/k/k", createdAt: "2026-11-20T10:00:00Z", mergedAt: null, state: "open" })], [rawCommit(), rawCommit({ sha: "b", repo: null })]);
    const sliced = CodeStats.forRepo(CodeStats.inRange(activity, { from: "2026-12-01", to: "2026-12-31" }), Stats.ALL_REPOS);
    assert.deepEqual([sliced.opened.length, sliced.commits.length], [1, 2]);
    assert.deepEqual(CodeStats.forRepo(activity, Stats.OTHER_REPOS).commits.map((c) => c.sha), ["b"]);
    assert.equal(CodeStats.forRepo(activity, "gitlab.com/k/k").opened.length, 1);
  });

  it("slices by the exact bounds of a plan week", () => {
    const activity = activityOf([], [rawCommit({ sha: "before", authoredAt: "2026-12-05T22:30:00Z" }), rawCommit({ sha: "after", authoredAt: "2026-12-05T23:30:00Z" })]);
    const range = Stats.planWeekRange({ start: new Date("2026-12-05T23:00:00Z"), end: new Date("2026-12-12T23:00:00Z") }, new Date("2026-12-08T10:00:00Z"));
    assert.deepEqual(CodeStats.inRange(activity, range).commits.map((c) => c.sha), ["after"]);
  });
});

describe("lifecycle", () => {
  it("measures the medians and shares over my pull requests", () => {
    const activity = activityOf([
      rawPr(),
      rawPr({ number: 2, mergedAt: "2026-12-02T10:00:00Z", reviews: [], checks: "FAILURE" }),
      rawPr({ number: 3, state: "open", mergedAt: null, closedAt: null, reviews: [] }),
    ]);
    const lifecycle = CodeStats.lifecycle(activity);
    assert.deepEqual(
      [lifecycle.medianFirstReviewMs, lifecycle.medianMergeMs, lifecycle.unapprovedShare, lifecycle.greenShare],
      [2 * 3600000, 15 * 3600000, 0.5, 0.5],
    );
  });

  it("leaves the shares unmeasured without merged pull requests", () => {
    const lifecycle = CodeStats.lifecycle(activityOf([]));
    assert.deepEqual([lifecycle.medianMergeMs, lifecycle.unapprovedShare, lifecycle.greenShare], [null, null, null]);
  });
});

describe("codeRecords", () => {
  const records = (prs, commits) => Object.fromEntries(CodeStats.codeRecords(activityOf(prs, commits)).map((r) => [r.id, r]));

  it("finds the biggest pull request, the fastest merge and the longest wait", () => {
    const found = records([rawPr(), rawPr({ number: 2, additions: 900, mergedAt: "2026-12-03T10:00:00Z" })], []);
    assert.deepEqual([found.biggestPr.pr.number, found.biggestPr.lines, found.fastestMerge.pr.number, found.longestWait.pr.number], [2, 920, 1, 2]);
  });

  it("finds the most discussed of my pull requests", () => {
    const found = records([rawPr(), rawPr({ number: 2, comments: [rawPr().comments[0], rawPr().comments[0]] })], []);
    assert.deepEqual([found.mostDiscussed.pr.number, found.mostDiscussed.count], [2, 2]);
  });

  it("counts the net lines removed only when merges removed more than they added", () => {
    assert.equal(records([rawPr({ additions: 5, deletions: 50 })], []).cleaner.lines, 45);
    assert.equal(records([rawPr()], []).cleaner, undefined);
  });

  it("finds the biggest commit, the busiest commit day, the commit streak and the night commits", () => {
    const found = records([], [
      rawCommit({ sha: "a", additions: 500 }),
      rawCommit({ sha: "b", authoredAt: "2026-12-01T03:00:00+00:00" }),
      rawCommit({ sha: "c", authoredAt: "2026-12-02T09:00:00+00:00" }),
    ]);
    assert.deepEqual(
      [found.biggestCommit.lines, found.busiestCommitDay.day, found.busiestCommitDay.count, found.commitStreak.count, found.nightCommits.count],
      [502, "2026-12-01", 2, 2, 1],
    );
  });

  it("gives no record without activity", () => {
    assert.deepEqual(CodeStats.codeRecords(activityOf([], [])), []);
  });
});
