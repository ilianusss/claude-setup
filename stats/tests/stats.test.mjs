import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loadScripts } from "./scripts.mjs";

const { Stats } = loadScripts(["stats.js"], ["Stats"]);

function skill({ ts = "2026-12-02T10:00:00+00:00", skill = "writing-tests-first", trigger = "model", repo = "github.com/me/app", agent = null, session = "s1" } = {}) {
  return Stats.toSkillEvent({ ts, skill, trigger, repo, agent, session });
}

describe("periodRange", () => {
  it("runs the current week from Monday to Sunday and compares it with last week up to the same weekday", () => {
    assert.deepEqual(Stats.periodRange("week", "2026-12-09", null), {
      from: "2026-12-07",
      to: "2026-12-13",
      previous: { from: "2026-11-30", to: "2026-12-02" },
    });
  });

  it("starts the week on the Monday when today is Sunday", () => {
    assert.equal(Stats.periodRange("week", "2026-12-13", null).from, "2026-12-07");
  });

  it("runs the current month from the 1st to its last day and compares it with last month up to the same day", () => {
    assert.deepEqual(Stats.periodRange("month", "2026-12-08", null), {
      from: "2026-12-01",
      to: "2026-12-31",
      previous: { from: "2026-11-01", to: "2026-11-08" },
    });
  });

  it("ends February on its last day", () => {
    assert.equal(Stats.periodRange("month", "2028-02-10", null).to, "2028-02-29");
  });

  it("stops the previous month at its last day when it is shorter", () => {
    assert.deepEqual(Stats.periodRange("month", "2026-03-31", null).previous, { from: "2026-02-01", to: "2026-02-28" });
  });

  it("runs the current year from 1 January to 31 December and compares it with last year up to the same date", () => {
    assert.deepEqual(Stats.periodRange("year", "2026-12-08", null), {
      from: "2026-01-01",
      to: "2026-12-31",
      previous: { from: "2025-01-01", to: "2025-12-08" },
    });
  });

  it("compares 29 February with 28 February of the year before", () => {
    assert.equal(Stats.periodRange("year", "2028-02-29", null).previous.to, "2027-02-28");
  });

  it("runs all time from the first day with data to today, with nothing to compare", () => {
    assert.deepEqual(Stats.periodRange("all", "2026-12-08", "2026-10-30"), { from: "2026-10-30", to: "2026-12-08", previous: null });
  });

  it("runs all time over today alone without data", () => {
    assert.deepEqual(Stats.periodRange("all", "2026-12-08", null), { from: "2026-12-08", to: "2026-12-08", previous: null });
  });
});

describe("planWeekRange", () => {
  const week = { start: new Date("2026-12-05T23:00:00Z"), end: new Date("2026-12-12T23:00:00Z") };

  it("runs from reset to reset over the calendar days it touches, and compares it with last week up to the same moment", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    assert.deepEqual(Stats.planWeekRange(week, now), {
      from: "2026-12-05",
      to: "2026-12-12",
      start: week.start,
      end: week.end,
      previous: { from: "2026-11-28", to: "2026-12-01", start: new Date("2026-11-28T23:00:00Z"), end: new Date("2026-12-01T10:00:00Z") },
    });
  });

  it("ends on the day before the reset when the reset falls at midnight", () => {
    const midnight = { start: new Date("2026-12-07T00:00:00Z"), end: new Date("2026-12-14T00:00:00Z") };
    assert.equal(Stats.planWeekRange(midnight, new Date("2026-12-08T10:00:00Z")).to, "2026-12-13");
  });
});

describe("inRange", () => {
  const at = (ts) => skill({ ts });
  const kept = (items, range) => Stats.inRange(items, range).map((item) => item.date.toISOString());

  it("keeps the items of every day of a day range", () => {
    assert.deepEqual(kept([at("2026-12-06T23:59:00Z"), at("2026-12-07T00:00:00Z"), at("2026-12-13T23:59:00Z"), at("2026-12-14T00:00:00Z")], { from: "2026-12-07", to: "2026-12-13" }), [
      "2026-12-07T00:00:00.000Z",
      "2026-12-13T23:59:00.000Z",
    ]);
  });

  it("keeps an item at the start of an exact range and drops one at its end", () => {
    const range = Stats.planWeekRange({ start: new Date("2026-12-05T23:00:00Z"), end: new Date("2026-12-12T23:00:00Z") }, new Date("2026-12-08T10:00:00Z"));
    assert.deepEqual(kept([at("2026-12-05T22:30:00Z"), at("2026-12-05T23:00:00Z"), at("2026-12-12T22:59:00Z"), at("2026-12-12T23:00:00Z")], range), [
      "2026-12-05T23:00:00.000Z",
      "2026-12-12T22:59:00.000Z",
    ]);
  });
});

describe("granularity", () => {
  it("counts per day over a week or a month", () => {
    assert.equal(Stats.granularity("week", Stats.periodRange("week", "2026-12-08", null)), "day");
    assert.equal(Stats.granularity("month", Stats.periodRange("month", "2026-12-08", null)), "day");
  });

  it("counts per week over a year", () => {
    assert.equal(Stats.granularity("year", Stats.periodRange("year", "2026-12-08", null)), "week");
  });

  it("counts all time per week up to 26 weeks and per month beyond", () => {
    assert.equal(Stats.granularity("all", { from: "2026-06-15", to: "2026-12-08" }), "week");
    assert.equal(Stats.granularity("all", { from: "2026-06-01", to: "2026-12-08" }), "month");
  });
});

describe("bucketKeys", () => {
  it("lists every day of the range", () => {
    assert.deepEqual(Stats.bucketKeys({ from: "2026-12-30", to: "2027-01-02" }, "day"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  });

  it("lists the Monday of every week the range touches", () => {
    assert.deepEqual(Stats.bucketKeys({ from: "2026-12-02", to: "2026-12-14" }, "week"), ["2026-11-30", "2026-12-07", "2026-12-14"]);
  });

  it("lists the first day of every month the range touches", () => {
    assert.deepEqual(Stats.bucketKeys({ from: "2026-11-20", to: "2027-01-03" }, "month"), ["2026-11-01", "2026-12-01", "2027-01-01"]);
  });
});

describe("buckets", () => {
  it("sums a measure per bucket and leaves empty buckets at zero", () => {
    const items = [{ day: "2026-12-01", n: 2 }, { day: "2026-12-03", n: 5 }, { day: "2026-12-08", n: 1 }];

    const counted = Stats.buckets(items, { from: "2026-12-01", to: "2026-12-14" }, "week", (own) => own.reduce((t, i) => t + i.n, 0));

    assert.deepEqual(counted, [{ key: "2026-11-30", total: 7 }, { key: "2026-12-07", total: 1 }, { key: "2026-12-14", total: 0 }]);
  });
});

describe("repoUrl", () => {
  it("links a repo to its page on its forge", () => {
    assert.equal(Stats.repoUrl("gitlab.cri.epita.fr/ing/t17"), "https://gitlab.cri.epita.fr/ing/t17");
  });

  it("links nothing for all repos or the repos without a forge remote", () => {
    assert.equal(Stats.repoUrl(Stats.ALL_REPOS), null);
    assert.equal(Stats.repoUrl(Stats.OTHER_REPOS), null);
  });
});

describe("forRepo", () => {
  const items = [{ repo: "github.com/me/app" }, { repo: null }, { repo: "gitlab.com/k/k" }];

  it("keeps everything for all repos", () => {
    assert.equal(Stats.forRepo(items, Stats.ALL_REPOS).length, 3);
  });

  it("keeps the items without a forge remote for others", () => {
    assert.deepEqual(Stats.forRepo(items, Stats.OTHER_REPOS), [{ repo: null }]);
  });

  it("keeps the items of one repo", () => {
    assert.deepEqual(Stats.forRepo(items, "gitlab.com/k/k"), [{ repo: "gitlab.com/k/k" }]);
  });
});

describe("longestStreak", () => {
  it("counts the longest run of consecutive days, duplicates once", () => {
    assert.equal(Stats.longestStreak(["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-04", "2026-12-05", "2026-12-06"]), 3);
  });

  it("is zero without days", () => {
    assert.equal(Stats.longestStreak([]), 0);
  });
});

describe("delta", () => {
  it("is the relative change", () => {
    assert.equal(Stats.delta(15, 10), 0.5);
  });

  it("is null when there was nothing before", () => {
    assert.equal(Stats.delta(3, 0), null);
  });
});

describe("skillRanking", () => {
  it("ranks the skills by loads and splits each by trigger", () => {
    const ranking = Stats.skillRanking([
      skill({ skill: "a" }),
      skill({ skill: "b" }),
      skill({ skill: "b", trigger: "user" }),
      skill({ skill: "b", ts: "2026-12-05T10:00:00+00:00" }),
    ]);

    assert.deepEqual(
      ranking.map((r) => [r.skill, r.total, r.byTrigger.get("model") ?? 0, r.byTrigger.get("user") ?? 0, r.lastDay]),
      [
        ["b", 3, 2, 1, "2026-12-05"],
        ["a", 1, 1, 0, "2026-12-02"],
      ],
    );
  });
});

describe("skillRecords", () => {
  const events = [
    skill({ ts: "2026-12-01T02:30:00+00:00", skill: "a", session: "s1" }),
    skill({ ts: "2026-12-01T04:00:00+00:00", skill: "a", session: "s1" }),
    skill({ ts: "2026-12-02T10:00:00+00:00", skill: "b", session: "s2", trigger: "user" }),
    skill({ ts: "2026-12-05T10:00:00+00:00", skill: "a", session: "s3", agent: "Explore" }),
  ];
  const records = Object.fromEntries(Stats.skillRecords(events, events).map((r) => [r.id, r]));

  it("counts the night loads", () => {
    assert.equal(records.nightOwl.count, 2);
  });

  it("finds the busiest day and the longest streak", () => {
    assert.deepEqual([records.busiestDay.day, records.busiestDay.count, records.streak.count], ["2026-12-01", 2, 2]);
  });

  it("finds the favourite skill and its share", () => {
    assert.deepEqual([records.favourite.skill, records.favourite.share], ["a", 0.75]);
  });

  it("counts the skills typed by hand and the share loaded by subagents", () => {
    assert.deepEqual([records.handmade.count, records.subagents.share], [1, 0.25]);
  });

  it("names the skill first loaded the most recently", () => {
    assert.deepEqual([records.discovery.skill, records.discovery.day], ["b", "2026-12-02"]);
  });

  it("gives no record without loads", () => {
    assert.deepEqual(Stats.skillRecords([], []), []);
  });
});

describe("repo choices", () => {
  const repos = [{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }];
  const none = Stats.NO_REPO_CHOICES;

  it("lists every repo as active when none was archived or deleted", () => {
    assert.deepEqual(Stats.repoLists(repos, none), { active: repos, archived: [] });
  });

  it("moves an archived repo out of the active list, in its order", () => {
    const choices = Stats.archiveRepo(Stats.archiveRepo(none, "c"), "a");
    assert.deepEqual(Stats.repoLists(repos, choices), { active: [{ key: "b" }, { key: "d" }], archived: [{ key: "a" }, { key: "c" }] });
  });

  it("puts an unarchived repo back in the active list", () => {
    const choices = Stats.unarchiveRepo(Stats.archiveRepo(none, "b"), "b");
    assert.deepEqual(Stats.repoLists(repos, choices).active, repos);
  });

  it("leaves a deleted repo out of both lists, archived or not", () => {
    const choices = Stats.deleteRepo(Stats.deleteRepo(Stats.archiveRepo(none, "a"), "a"), "d");
    assert.deepEqual(Stats.repoLists(repos, choices), { active: [{ key: "b" }, { key: "c" }], archived: [] });
  });

  it("records each choice once", () => {
    assert.deepEqual(Stats.archiveRepo(Stats.archiveRepo(none, "a"), "a"), { archived: ["a"], deleted: [] });
  });

  it("reads stored choices and falls back to none for anything malformed", () => {
    assert.deepEqual(Stats.parseRepoChoices('{"archived":["a"],"deleted":["b"]}'), { archived: ["a"], deleted: ["b"] });
    assert.deepEqual([Stats.parseRepoChoices(null), Stats.parseRepoChoices("{"), Stats.parseRepoChoices('{"archived":"a"}')], [none, none, none]);
  });

  it("drops the items of the deleted repos and keeps the items without a repo", () => {
    const items = [{ repo: "a" }, { repo: null }, { repo: "b" }];
    assert.deepEqual(Stats.withoutRepos(items, ["a"]), [{ repo: null }, { repo: "b" }]);
  });
});
