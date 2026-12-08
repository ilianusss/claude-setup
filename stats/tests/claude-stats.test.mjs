import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadScripts } from "./scripts.mjs";

const { ClaudeStats } = loadScripts(["stats.js", "claude-stats.js"], ["ClaudeStats"]);

function rawSession(overrides = {}) {
  return {
    session_id: "s1",
    start: "2026-11-02T10:00:00+00:00",
    end: "2026-11-02T10:30:00+00:00",
    repo: "github.com/me/app",
    branch: "feat/refresh-token-rotation",
    entrypoint: "cli",
    prompts: 4,
    models: { "claude-opus-5-5": { input: 10, output: 1000, cache_read: 8000, cache_creation: 990 } },
    cost_usd: 1.5,
    lines_added: 120,
    lines_removed: 14,
    tools: { Bash: 3, Read: 2 },
    subagents: { Explore: 1 },
    ...overrides,
  };
}

const sessionOf = (overrides) => ClaudeStats.sessions([rawSession(overrides)])[0];
const outputOf = (output) => ({ m: { input: 0, output, cache_read: 0, cache_creation: 0 } });

describe("sessions", () => {
  it("dates a session on its start and measures its duration", () => {
    const session = sessionOf({ start: "2026-11-02T23:50:00+00:00", end: "2026-11-03T00:20:00+00:00" });
    assert.deepEqual([session.day, session.hour, session.durationMs], ["2026-11-02", 23, 30 * 60 * 1000]);
  });

  it("sums each token counter over every model of the session", () => {
    const session = sessionOf({
      models: {
        "claude-opus-5-5": { input: 10, output: 1000, cache_read: 8000, cache_creation: 990 },
        "claude-haiku-5-5": { input: 5, output: 200, cache_read: 0, cache_creation: 0 },
      },
    });
    assert.deepEqual(session.tokens, { input: 15, output: 1200, cacheRead: 8000, cacheCreation: 990, total: 10205 });
  });

  it("names the model that wrote the most output tokens as the session model, whatever its cache reads", () => {
    const session = sessionOf({
      models: {
        "claude-haiku-5-5": { input: 5, output: 9000, cache_read: 0, cache_creation: 0 },
        "claude-opus-5-5": { input: 10, output: 1000, cache_read: 8000, cache_creation: 990 },
      },
    });
    assert.equal(session.model, "claude-haiku-5-5");
  });

  it("keeps a session logged without cost or lines as unmeasured", () => {
    const session = sessionOf({ cost_usd: null, lines_added: null, lines_removed: null });
    assert.deepEqual([session.cost, session.linesAdded, session.linesRemoved], [null, null, null]);
  });

  it("keeps a session outside any forge repo with no repo", () => {
    assert.equal(sessionOf({ repo: null }).repo, null);
  });
});

describe("cacheHitRate", () => {
  it("is the share of the input tokens read from the cache", () => {
    assert.equal(ClaudeStats.cacheHitRate({ input: 10, cacheRead: 8000, cacheCreation: 1990 }), 0.8);
  });

  it("is null without any input token", () => {
    assert.equal(ClaudeStats.cacheHitRate({ input: 0, cacheRead: 0, cacheCreation: 0 }), null);
  });
});

describe("usageCounts", () => {
  it("adds up the counts of every session, the most used first", () => {
    const sessions = ClaudeStats.sessions([rawSession({ tools: { Bash: 3, Read: 2 } }), rawSession({ session_id: "s2", tools: { Read: 4, "mcp:context7": 1 } })]);
    assert.deepEqual(ClaudeStats.usageCounts(sessions, "tools"), [["Read", 6], ["Bash", 3], ["mcp:context7", 1]]);
  });
});

describe("outputByModel", () => {
  it("adds up the output tokens of each model, the most used first", () => {
    const sessions = ClaudeStats.sessions([
      rawSession({ models: { "claude-opus-5-5": { input: 1, output: 100, cache_read: 0, cache_creation: 0 } } }),
      rawSession({ session_id: "s2", models: { "claude-haiku-5-5": { input: 1, output: 300, cache_read: 0, cache_creation: 0 } } }),
    ]);
    assert.deepEqual(ClaudeStats.outputByModel(sessions), [["claude-haiku-5-5", 300], ["claude-opus-5-5", 100]]);
  });
});

describe("effortByModel", () => {
  const opus = (output) => ({ "claude-opus-5-5": { input: 1, output, cache_read: 0, cache_creation: 0 } });

  it("splits the output tokens of each model by effort, from the lowest effort to the highest, the most used model first", () => {
    const sessions = ClaudeStats.sessions([
      rawSession({ models: opus(100), output_by_effort: { "claude-opus-5-5": { max: 10, high: 60, low: 30 } } }),
      rawSession({
        session_id: "s2",
        models: { ...opus(50), "claude-sonnet-5-5": { input: 1, output: 400, cache_read: 0, cache_creation: 0 } },
        output_by_effort: { "claude-opus-5-5": { high: 50 }, "claude-sonnet-5-5": { medium: 400 } },
      }),
    ]);
    assert.deepEqual(ClaudeStats.effortByModel(sessions), [
      { model: "claude-sonnet-5-5", output: 400, efforts: [["medium", 400]], unmeasured: 0 },
      { model: "claude-opus-5-5", output: 150, efforts: [["low", 30], ["high", 110], ["max", 10]], unmeasured: 0 },
    ]);
  });

  it("counts the output of a session logged without efforts as unmeasured", () => {
    const sessions = ClaudeStats.sessions([
      rawSession({ models: opus(100), output_by_effort: { "claude-opus-5-5": { high: 70 } } }),
      rawSession({ session_id: "s2", models: opus(50) }),
    ]);
    assert.deepEqual(ClaudeStats.effortByModel(sessions), [{ model: "claude-opus-5-5", output: 150, efforts: [["high", 70]], unmeasured: 80 }]);
  });
});

describe("claudeSummary", () => {
  it("measures the median duration, the cache hit rate and the measured cost", () => {
    const models = { m: { input: 10, output: 0, cache_read: 8000, cache_creation: 1990 } };
    const sessions = ClaudeStats.sessions([
      rawSession({ end: "2026-11-02T10:10:00+00:00", cost_usd: null, models }),
      rawSession({ session_id: "s2", end: "2026-11-02T10:30:00+00:00", cost_usd: 2, models }),
      rawSession({ session_id: "s3", end: "2026-11-02T12:00:00+00:00", cost_usd: 1, models }),
    ]);
    const summary = ClaudeStats.claudeSummary(sessions);
    assert.deepEqual([summary.medianDurationMs, summary.cacheHitRate, summary.cost], [30 * 60 * 1000, 0.8, 3]);
  });

  it("leaves the median duration and the cost unmeasured without sessions", () => {
    const summary = ClaudeStats.claudeSummary([]);
    assert.deepEqual([summary.medianDurationMs, summary.cost, summary.cacheHitRate], [null, null, null]);
  });
});

function pr(overrides = {}) {
  const fields = {
    repo: "github.com/me/app",
    number: 1,
    headRef: "feat/refresh-token-rotation",
    createdAt: "2026-11-02T09:00:00Z",
    closedAt: "2026-11-03T09:00:00Z",
    additions: 80,
    deletions: 20,
    ...overrides,
  };
  return { ...fields, id: `${fields.repo}#${fields.number}`, createdAt: new Date(fields.createdAt), closedAt: fields.closedAt && new Date(fields.closedAt) };
}

const linkedIds = (raws, pullRequests) =>
  [...ClaudeStats.linkSessions(ClaudeStats.sessions(raws), pullRequests)].map(([id, sessions]) => [id, sessions.map((s) => s.id)]);

describe("linkSessions", () => {
  it("links a session to the pull request of its repo and branch", () => {
    assert.deepEqual(linkedIds([rawSession()], [pr()]), [["github.com/me/app#1", ["s1"]]]);
  });

  it("never links a session on a default branch", () => {
    for (const branch of ["main", "master", "develop"]) {
      assert.deepEqual(linkedIds([rawSession({ branch })], [pr({ headRef: branch })]), []);
    }
  });

  it("never links a session to a pull request of another repo with the same branch name", () => {
    assert.deepEqual(linkedIds([rawSession({ repo: "gitlab.com/me/app" })], [pr()]), []);
  });

  it("never links a session outside any forge repo", () => {
    assert.deepEqual(linkedIds([rawSession({ repo: null })], [pr({ repo: null })]), []);
  });

  it("links a session on a reused branch to the first pull request still open when it started", () => {
    const pullRequests = [
      pr({ number: 2, createdAt: "2026-11-05T09:00:00Z", closedAt: null }),
      pr({ number: 1, createdAt: "2026-11-01T09:00:00Z", closedAt: "2026-11-03T09:00:00Z" }),
    ];
    const sessions = [rawSession({ session_id: "before", start: "2026-11-02T10:00:00+00:00" }), rawSession({ session_id: "after", start: "2026-11-04T10:00:00+00:00" })];
    assert.deepEqual(linkedIds(sessions, pullRequests), [["github.com/me/app#1", ["before"]], ["github.com/me/app#2", ["after"]]]);
  });
});

describe("crossStats", () => {
  const crossOf = (raws, merged, all = merged) => ClaudeStats.crossStats(merged, ClaudeStats.linkSessions(ClaudeStats.sessions(raws), all));

  it("measures the share of merged pull requests worked on with Claude", () => {
    assert.equal(crossOf([rawSession()], [pr(), pr({ number: 2, headRef: "fix/other" })]).linkedShare, 0.5);
  });

  it("measures the output tokens per merged line of the pull requests worked on with Claude", () => {
    const raws = [rawSession({ models: outputOf(300) })];
    assert.equal(crossOf(raws, [pr({ additions: 80, deletions: 20 }), pr({ number: 2, headRef: "fix/other", additions: 1000 })]).outputPerLine, 3);
  });

  it("names the most and the least expensive merged pull requests", () => {
    const raws = [rawSession({ session_id: "s1", cost_usd: 2 }), rawSession({ session_id: "s2", cost_usd: 1 }), rawSession({ session_id: "s3", branch: "fix/cheap", cost_usd: 0.5 })];
    const cross = crossOf(raws, [pr(), pr({ number: 2, headRef: "fix/cheap" })]);
    assert.deepEqual([cross.mostExpensive.pr.number, cross.mostExpensive.cost, cross.leastExpensive.pr.number, cross.leastExpensive.cost], [1, 3, 2, 0.5]);
  });

  it("leaves every measure unmeasured without any merged pull request", () => {
    assert.deepEqual(crossOf([rawSession()], []), { linkedShare: null, outputPerLine: null, mostExpensive: null, leastExpensive: null });
  });
});

describe("claudeRecords", () => {
  const record = (raws, id) => ClaudeStats.claudeRecords(ClaudeStats.sessions(raws)).find((r) => r.id === id);

  it("finds the longest session", () => {
    const raws = [rawSession({ session_id: "s1" }), rawSession({ session_id: "s2", end: "2026-11-02T14:00:00+00:00" })];
    assert.deepEqual(record(raws, "longestSession"), { id: "longestSession", durationMs: 4 * 60 * 60 * 1000, day: "2026-11-02" });
  });

  it("finds the session with the most typed messages and the one with the most output", () => {
    const raws = [rawSession({ session_id: "s1", prompts: 31, models: outputOf(5) }), rawSession({ session_id: "s2", start: "2026-11-03T10:00:00+00:00", end: "2026-11-03T11:00:00+00:00", models: outputOf(900) })];
    assert.deepEqual([record(raws, "chattiest").prompts, record(raws, "biggestOutput").tokens, record(raws, "biggestOutput").day], [31, 900, "2026-11-03"]);
  });

  it("finds the most expensive session and leaves it out when no session carries a cost", () => {
    assert.equal(record([rawSession({ cost_usd: 4 }), rawSession({ session_id: "s2", cost_usd: 1 })], "bigSpender").cost, 4);
    assert.equal(record([rawSession({ cost_usd: null })], "bigSpender"), undefined);
  });

  it("counts the night sessions only when there is one", () => {
    assert.equal(record([rawSession({ start: "2026-11-02T02:00:00+00:00", end: "2026-11-02T03:00:00+00:00" })], "nightSessions").count, 1);
    assert.equal(record([rawSession()], "nightSessions"), undefined);
  });

  it("finds the session that started the most subagents", () => {
    assert.equal(record([rawSession({ subagents: { Explore: 2, Plan: 1 } }), rawSession({ session_id: "s2" })], "mostSubagents").count, 3);
  });

  it("gives no record without any session", () => {
    assert.deepEqual(ClaudeStats.claudeRecords([]), []);
  });
});

const WEEK_RESET = Date.UTC(2026, 11, 7, 5) / 1000;
const PREVIOUS_RESET = WEEK_RESET - 7 * 24 * 3600;
const HOUR_MS = 3600 * 1000;
const limitPoint = (ts, used, overrides = {}) => ({ ts, used, resetsAt: WEEK_RESET, fiveHour: null, ...overrides });

describe("limitWindows", () => {
  it("groups the points by weekly reset and dates each window over the seven days before it", () => {
    const windows = ClaudeStats.limitWindows([
      limitPoint("2026-11-29T10:00:00+00:00", 90, { resetsAt: PREVIOUS_RESET }),
      limitPoint("2026-12-01T10:00:00+00:00", 20),
      limitPoint("2026-12-04T10:00:00+00:00", 70),
    ]);
    assert.deepEqual(
      windows.map((w) => [w.start.toISOString(), w.end.toISOString(), w.points.map((p) => p.used), w.last]),
      [
        ["2026-11-23T05:00:00.000Z", "2026-11-30T05:00:00.000Z", [90], 90],
        ["2026-11-30T05:00:00.000Z", "2026-12-07T05:00:00.000Z", [20, 70], 70],
      ],
    );
  });

  it("drops a point two sessions recorded at the same time", () => {
    const windows = ClaudeStats.limitWindows([limitPoint("2026-12-01T10:00:00+00:00", 20), limitPoint("2026-12-01T10:00:00+00:00", 20)]);
    assert.equal(windows[0].points.length, 1);
  });

  it("is empty without any point", () => {
    assert.deepEqual(ClaudeStats.limitWindows([]), []);
  });
});

describe("limitPace and limitProjection", () => {
  const [window] = ClaudeStats.limitWindows([limitPoint("2026-12-04T05:00:00+00:00", 40)]);

  it("paces the share of the week elapsed, capped at 100", () => {
    assert.deepEqual([ClaudeStats.limitPace(window, new Date("2026-12-03T17:00:00Z")), ClaudeStats.limitPace(window, new Date("2026-12-09T05:00:00Z"))], [50, 100]);
  });

  it("extrapolates the last point at the same rate to the end of the week", () => {
    assert.equal(ClaudeStats.limitProjection(window, new Date("2026-12-04T06:00:00Z")), 70);
  });

  it("projects nothing once the week has reset", () => {
    assert.equal(ClaudeStats.limitProjection(window, new Date("2026-12-07T05:00:00Z")), null);
  });
});

describe("averageWeekCurve", () => {
  it("averages the weeks hour by hour from the start of each week, holding each measure until the next", () => {
    const curve = ClaudeStats.averageWeekCurve(
      ClaudeStats.limitWindows([
        limitPoint("2026-11-23T05:00:00+00:00", 30, { resetsAt: PREVIOUS_RESET }),
        limitPoint("2026-11-24T05:00:00+00:00", 60, { resetsAt: PREVIOUS_RESET }),
        limitPoint("2026-11-30T05:00:00+00:00", 10),
        limitPoint("2026-12-01T05:00:00+00:00", 40),
      ]),
    );
    assert.deepEqual([curve.length, curve[0], curve[23], curve[24], curve[168]], [169, 20, 20, 50, 50]);
  });
});

describe("planWeeks", () => {
  const measuredWeek = [limitPoint("2026-11-30T10:00:00+00:00", 20), limitPoint("2026-12-01T10:00:00+00:00", 60)];
  const costed = (session_id, start, end, cost_usd) => rawSession({ session_id, start, end, cost_usd });

  it("records when a week hit the cap and how long it stayed blocked until the reset", () => {
    const [week] = ClaudeStats.planWeeks(ClaudeStats.limitWindows([limitPoint("2026-11-30T10:00:00+00:00", 20), limitPoint("2026-12-05T05:00:00+00:00", 100)]), []);
    assert.deepEqual([week.final, week.cappedAt.toISOString(), week.blockedMs], [100, "2026-12-05T05:00:00.000Z", 48 * HOUR_MS]);
  });

  it("prices a point of the plan from the API cost over the measured part of the week, and the unused points at that price", () => {
    const sessions = ClaudeStats.sessions([
      costed("inside", "2026-11-30T12:00:00+00:00", "2026-11-30T13:00:00+00:00", 8),
      costed("half-before", "2026-11-30T09:00:00+00:00", "2026-11-30T11:00:00+00:00", 4),
      costed("after-last-measure", "2026-12-03T10:00:00+00:00", "2026-12-03T11:00:00+00:00", 50),
    ]);
    const [week] = ClaudeStats.planWeeks(ClaudeStats.limitWindows(measuredWeek), sessions);
    assert.deepEqual([week.dollarsPerPercent, week.wastedDollars], [0.25, 10]);
  });

  it("prices a week too thin to measure at the rate of the other weeks", () => {
    const sessions = ClaudeStats.sessions([costed("inside", "2026-11-30T12:00:00+00:00", "2026-11-30T13:00:00+00:00", 8)]);
    const weeks = ClaudeStats.planWeeks(ClaudeStats.limitWindows([limitPoint("2026-11-27T10:00:00+00:00", 70, { resetsAt: PREVIOUS_RESET }), ...measuredWeek]), sessions);
    assert.deepEqual(weeks.map((w) => [w.final, w.dollarsPerPercent, w.isPooledRate, w.wastedDollars]), [[70, 0.2, true, 6], [60, 0.2, false, 8]]);
  });
});

describe("planSummary", () => {
  const week = (final, blockedMs, wastedDollars) => ({ final, blockedMs, wastedDollars });

  it("averages the end of week, the blocked time of the capped weeks and the value lost over the priced weeks", () => {
    assert.deepEqual(ClaudeStats.planSummary([week(100, 48 * HOUR_MS, 0), week(60, null, 10), week(80, null, null)]), {
      weeks: 3,
      averageFinal: 80,
      cappedWeeks: 1,
      averageBlockedMs: 48 * HOUR_MS,
      averageWastedDollars: 5,
      totalWastedDollars: 10,
    });
  });
});

describe("currentPlanWeek", () => {
  const windows = ClaudeStats.limitWindows([limitPoint("2026-11-29T10:00:00+00:00", 90, { resetsAt: PREVIOUS_RESET }), limitPoint("2026-12-01T10:00:00+00:00", 20)]);
  const bounds = (week) => [week.start.toISOString(), week.end.toISOString()];

  it("runs over the seven days before the latest reset when it is still ahead", () => {
    assert.deepEqual(bounds(ClaudeStats.currentPlanWeek(windows, new Date("2026-12-04T10:00:00Z"))), ["2026-11-30T05:00:00.000Z", "2026-12-07T05:00:00.000Z"]);
  });

  it("moves an ended week forward by whole weeks, since the plan resets at the same time each week", () => {
    assert.deepEqual(bounds(ClaudeStats.currentPlanWeek(windows, new Date("2026-12-20T10:00:00Z"))), ["2026-12-14T05:00:00.000Z", "2026-12-21T05:00:00.000Z"]);
  });

  it("starts the next week at the very moment of the reset", () => {
    assert.deepEqual(bounds(ClaudeStats.currentPlanWeek(windows, new Date("2026-12-07T05:00:00Z"))), ["2026-12-07T05:00:00.000Z", "2026-12-14T05:00:00.000Z"]);
  });

  it("is unknown before the status line has recorded any plan usage", () => {
    assert.equal(ClaudeStats.currentPlanWeek([], new Date("2026-12-04T10:00:00Z")), null);
  });
});

describe("finishedWindows", () => {
  const windowEnding = (resetIso) => ClaudeStats.limitWindows([limitPoint(resetIso, 10, { resetsAt: Date.parse(resetIso) / 1000 })])[0];

  it("keeps the windows that reset on a day of the range, before now", () => {
    const windows = [windowEnding("2026-12-06T23:30:00Z"), windowEnding("2026-12-07T00:30:00Z"), windowEnding("2026-12-09T18:00:00Z")];
    const finished = ClaudeStats.finishedWindows(windows, { from: "2026-12-07", to: "2026-12-13" }, new Date("2026-12-09T12:00:00Z"));
    assert.deepEqual(finished.map((w) => w.end.toISOString()), ["2026-12-07T00:30:00.000Z"]);
  });

  it("keeps the windows that reset within the exact bounds of a plan week, from its start on", () => {
    const windows = [windowEnding("2026-12-07T04:00:00Z"), windowEnding("2026-12-07T05:00:00Z")];
    const range = { from: "2026-12-07", to: "2026-12-14", start: new Date("2026-12-07T05:00:00Z"), end: new Date("2026-12-14T05:00:00Z") };
    const finished = ClaudeStats.finishedWindows(windows, range, new Date("2026-12-08T12:00:00Z"));
    assert.deepEqual(finished.map((w) => w.end.toISOString()), ["2026-12-07T05:00:00.000Z"]);
  });
});

describe("fiveHourWindows", () => {
  const RESET = Date.UTC(2026, 11, 1, 15) / 1000;
  const point = (ts, used, resetsAt = RESET) => limitPoint(ts, 10, { fiveHour: { used, resetsAt } });

  it("keeps the peak of each five-hour window, dated over the five hours before its reset", () => {
    const windows = ClaudeStats.fiveHourWindows([point("2026-12-01T11:00:00Z", 20), point("2026-12-01T13:00:00Z", 64), point("2026-12-01T18:00:00Z", 100, RESET + 5 * 3600), limitPoint("2026-12-01T19:00:00Z", 10)]);
    assert.deepEqual(
      windows.map((w) => [w.start.toISOString(), w.day, w.peak, w.isCapped]),
      [
        ["2026-12-01T10:00:00.000Z", "2026-12-01", 64, false],
        ["2026-12-01T15:00:00.000Z", "2026-12-01", 100, true],
      ],
    );
  });
});

const MTOK = 1000000;

describe("priceOf", () => {
  it("prices a model by the longest known prefix of its id", () => {
    assert.deepEqual([ClaudeStats.priceOf("claude-opus-5-5").input, ClaudeStats.priceOf("claude-opus-5").input, ClaudeStats.priceOf("claude-opus-5-5-20261001").output], [4, 5, 20]);
  });

  it("leaves an unknown model unpriced", () => {
    assert.equal(ClaudeStats.priceOf("claude-something-new"), null);
  });
});

describe("tokenCosts", () => {
  it("prices each token category of each model, cache writes per lifetime and the unsplit rest at the five-minute rate", () => {
    const sessions = ClaudeStats.sessions([
      rawSession({
        models: { "claude-opus-5-5": { input: MTOK, output: MTOK, cache_read: MTOK, cache_creation: 3 * MTOK } },
        cache_writes: { "claude-opus-5-5": { "5m": MTOK, "1h": MTOK } },
      }),
    ]);
    assert.deepEqual(ClaudeStats.tokenCosts(sessions), { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 + 8 + 5, total: 42.2, unpricedTokens: 0 });
  });

  it("counts the tokens of a model it cannot price apart", () => {
    const sessions = ClaudeStats.sessions([rawSession({ models: { "claude-unknown": { input: 1, output: 2, cache_read: 3, cache_creation: 4 } } })]);
    assert.deepEqual([ClaudeStats.tokenCosts(sessions).total, ClaudeStats.tokenCosts(sessions).unpricedTokens], [0, 10]);
  });
});

describe("cacheSummary", () => {
  const recache = (tokens, idle_s, model = "claude-opus-5-5") => ({ ts: "2026-11-02T10:20:00+00:00", model, tokens, idle_s });

  it("adds up the recaches and prices them at the one-hour write price", () => {
    const sessions = ClaudeStats.sessions([rawSession({ recaches: [recache(MTOK, 4000), recache(MTOK / 2, 60, "claude-sonnet-5-5")] })]);
    const summary = ClaudeStats.cacheSummary(sessions);
    assert.deepEqual([summary.recaches, summary.recacheTokens, summary.recacheCost], [2, 1.5 * MTOK, 8 + 2]);
  });

  it("measures the median starting context, the peak and the average over every reply", () => {
    const sessions = ClaudeStats.sessions([
      rawSession({ context: { start: 40000, peak: 90000, total: 300000, replies: 5 } }),
      rawSession({ session_id: "s2", context: { start: 50000, peak: 60000, total: 100000, replies: 2 } }),
      rawSession({ session_id: "s3", context: { start: 60000, peak: 70000, total: 0, replies: 0 } }),
      rawSession({ session_id: "s4", context: null }),
    ]);
    const summary = ClaudeStats.cacheSummary(sessions);
    assert.deepEqual([summary.medianStart, summary.peak, summary.averageContext], [50000, 90000, 400000 / 7]);
  });

  it("leaves the context unmeasured for sessions logged before it was tracked", () => {
    const summary = ClaudeStats.cacheSummary(ClaudeStats.sessions([rawSession()]));
    assert.deepEqual([summary.medianStart, summary.peak, summary.averageContext, summary.recaches], [null, null, null, 0]);
  });
});

describe("recachesByIdle", () => {
  it("groups the recaches by the idle time before them", () => {
    const at = (tokens, idle_s) => ({ ts: "2026-11-02T10:20:00+00:00", model: "m", tokens, idle_s });
    const sessions = ClaudeStats.sessions([rawSession({ recaches: [at(10, 30), at(20, 299), at(30, 300), at(40, 3600), at(50, 9000)] })]);
    assert.deepEqual(ClaudeStats.recachesByIdle(sessions), [
      { key: "under5m", count: 2, tokens: 30 },
      { key: "under1h", count: 1, tokens: 30 },
      { key: "over1h", count: 2, tokens: 90 },
    ]);
  });
});

describe("cache records", () => {
  const record = (raws, id) => ClaudeStats.claudeRecords(ClaudeStats.sessions(raws)).find((r) => r.id === id);

  it("finds the session with the biggest context", () => {
    const raws = [rawSession({ context: { start: 1, peak: 200000, total: 1, replies: 1 } }), rawSession({ session_id: "s2", context: { start: 1, peak: 9, total: 1, replies: 1 } })];
    assert.deepEqual([record(raws, "biggestContext").tokens, record(raws, "biggestContext").day], [200000, "2026-11-02"]);
  });

  it("finds the costliest recache and its idle time", () => {
    const raws = [rawSession({ recaches: [{ ts: "2026-11-02T10:20:00+00:00", model: "claude-opus-5-5", tokens: MTOK, idle_s: 7200 }] })];
    assert.deepEqual([record(raws, "costliestRecache").cost, record(raws, "costliestRecache").idleS], [8, 7200]);
  });
});
