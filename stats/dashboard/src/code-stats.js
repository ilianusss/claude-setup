"use strict";

const CodeStats = (() => {
  const PR_TYPES = ["feat", "fix", "docs", "chore", "refactor", "test", "build", "ci", "perf", "style", "revert"];
  const OTHER_TYPE = "other";
  const CONVENTIONAL_HEADER = /^(?:\[[^\]]*\]\s*)*(\w+)(\([^)]*\))?!?:/;
  const EVENT_KINDS = ["opened", "merged", "closed", "reviews", "comments", "commits"];
  const { sum } = Stats;

  function prType(title) {
    const keyword = CONVENTIONAL_HEADER.exec(title.trim())?.[1].toLowerCase();
    return PR_TYPES.includes(keyword) ? keyword : OTHER_TYPE;
  }

  function toPullRequest(raw) {
    const created = new Date(raw.createdAt);
    const peerReviews = raw.reviews.filter((r) => !r.byMe);
    const firstReviewAt = peerReviews.length === 0 ? null : Math.min(...peerReviews.map((r) => new Date(r.submittedAt)));
    return {
      id: `${raw.repo}#${raw.number}`,
      forge: raw.forge,
      url: raw.url,
      repo: raw.repo,
      number: raw.number,
      title: raw.title,
      isMine: raw.isMine,
      headRef: raw.headRef,
      createdAt: created,
      mergedAt: raw.mergedAt ? new Date(raw.mergedAt) : null,
      closedAt: raw.closedAt ? new Date(raw.closedAt) : null,
      state: raw.state,
      type: prType(raw.title),
      additions: raw.additions,
      deletions: raw.deletions,
      checks: raw.checks,
      toFirstReviewMs: firstReviewAt === null ? null : firstReviewAt - created,
      toMergeMs: raw.mergedAt ? new Date(raw.mergedAt) - created : null,
      isApproved: peerReviews.some((r) => r.state === "APPROVED"),
      commentCount: raw.comments.length,
      reviews: raw.reviews,
      comments: raw.comments,
    };
  }

  function toCommit(raw) {
    return { ...Stats.stamp(new Date(raw.authoredAt)), sha: raw.sha, repo: raw.repo ?? null, additions: raw.additions, deletions: raw.deletions };
  }

  function prEvent(pr, timestamp) {
    return { ...Stats.stamp(new Date(timestamp)), repo: pr.repo, pr };
  }

  function activity(pullRequests, commits) {
    const mine = pullRequests.filter((pr) => pr.isMine);
    return {
      pullRequests,
      opened: mine.map((pr) => prEvent(pr, pr.createdAt)),
      merged: mine.filter((pr) => pr.mergedAt).map((pr) => prEvent(pr, pr.mergedAt)),
      closed: mine.filter((pr) => pr.state === "closed").map((pr) => prEvent(pr, pr.closedAt)),
      reviews: pullRequests
        .filter((pr) => !pr.isMine)
        .flatMap((pr) => pr.reviews.filter((r) => r.byMe).map((r) => ({ ...prEvent(pr, r.submittedAt), state: r.state }))),
      comments: pullRequests.flatMap((pr) => pr.comments.filter((c) => c.byMe).map((c) => prEvent(pr, c.createdAt))),
      commits,
    };
  }

  function sliceBy(activity, keep) {
    return { pullRequests: activity.pullRequests, ...Object.fromEntries(EVENT_KINDS.map((kind) => [kind, activity[kind].filter(keep)])) };
  }

  const inRange = (activity, range) => sliceBy(activity, (e) => e.day >= range.from && e.day <= range.to);

  function forRepo(activity, repo) {
    const kept = new Set(EVENT_KINDS.flatMap((kind) => Stats.forRepo(activity[kind], repo)));
    return sliceBy(activity, (e) => kept.has(e));
  }

  const shareOf = (items, predicate) => (items.length === 0 ? null : items.filter(predicate).length / items.length);

  function lifecycle(activity) {
    const merged = activity.merged.map((e) => e.pr);
    return {
      medianFirstReviewMs: Stats.median(activity.opened.map((e) => e.pr.toFirstReviewMs).filter((ms) => ms !== null)),
      medianMergeMs: Stats.median(merged.map((pr) => pr.toMergeMs)),
      unapprovedShare: shareOf(merged, (pr) => !pr.isApproved),
      greenShare: shareOf(merged.filter((pr) => pr.checks !== null), (pr) => pr.checks === "SUCCESS"),
    };
  }

  function prRecord(id, event, extra) {
    return event && { id, pr: event.pr, ...extra(event.pr) };
  }

  function mostDiscussed(opened) {
    const best = Stats.maxBy(opened, (e) => e.pr.commentCount);
    return best && best.pr.commentCount > 0 && { id: "mostDiscussed", pr: best.pr, count: best.pr.commentCount };
  }

  function cleaner(merged) {
    const lines = sum(merged.map((e) => e.pr.deletions - e.pr.additions));
    return lines > 0 && { id: "cleaner", lines };
  }

  function commitRecords(commits) {
    if (commits.length === 0) return [];
    const biggest = Stats.maxBy(commits, (c) => c.additions + c.deletions);
    const [busiestDay, busiestCount] = Stats.countBy(commits, (c) => c.day)[0];
    const night = commits.filter((c) => c.hour < Stats.NIGHT_END_HOUR);
    return [
      { id: "biggestCommit", lines: biggest.additions + biggest.deletions, repo: biggest.repo, day: biggest.day },
      { id: "busiestCommitDay", count: busiestCount, day: busiestDay },
      { id: "commitStreak", count: Stats.longestStreak(commits.map((c) => c.day)) },
      night.length > 0 && { id: "nightCommits", count: night.length },
    ];
  }

  function codeRecords(activity) {
    const merged = activity.merged;
    return [
      prRecord("biggestPr", Stats.maxBy(merged, (e) => e.pr.additions + e.pr.deletions), (pr) => ({ lines: pr.additions + pr.deletions })),
      prRecord("fastestMerge", Stats.maxBy(merged, (e) => -e.pr.toMergeMs), (pr) => ({ ms: pr.toMergeMs })),
      prRecord("longestWait", Stats.maxBy(merged, (e) => e.pr.toMergeMs), (pr) => ({ ms: pr.toMergeMs })),
      mostDiscussed(activity.opened),
      cleaner(merged),
      ...commitRecords(activity.commits),
    ].filter(Boolean);
  }

  return { EVENT_KINDS, prType, toPullRequest, toCommit, activity, inRange, forRepo, lifecycle, codeRecords };
})();
