"use strict";

const Stats = (() => {
  const ALL_REPOS = "";
  const OTHER_REPOS = "others";
  const NIGHT_END_HOUR = 5;
  const EARLY_END_HOUR = 9;
  const FIRST_WEEKEND_DAY = 5;
  const MINUTES_PER_DAY = 24 * 60;
  const HOURS_PER_DAY = 24;
  const DAYS_PER_WEEK = 7;
  const MAX_WEEKLY_BUCKETS = 26;

  const pad = (n) => String(n).padStart(2, "0");
  const sum = (values) => values.reduce((total, value) => total + value, 0);

  function dayKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseDay(key) {
    const [year, month, day] = key.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  function addDays(key, days) {
    const date = parseDay(key);
    date.setDate(date.getDate() + days);
    return dayKey(date);
  }

  function daysBetween(from, to) {
    const days = [];
    for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
    return days;
  }

  const weekdayOf = (date) => (date.getDay() + 6) % DAYS_PER_WEEK;

  function weekStart(key) {
    return addDays(key, -weekdayOf(parseDay(key)));
  }

  const monthStart = (key) => `${key.slice(0, 7)}-01`;

  function lastDayOfMonth(year, monthIndex) {
    return dayKey(new Date(year, monthIndex + 1, 0));
  }

  function sameDayIn(year, monthIndex, day) {
    const last = lastDayOfMonth(year, monthIndex);
    return Number(last.slice(8)) < day ? last : dayKey(new Date(year, monthIndex, day));
  }

  function periodRange(period, today, firstDay) {
    const date = parseDay(today);
    const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
    if (period === "week") {
      const from = weekStart(today);
      return { from, to: addDays(from, DAYS_PER_WEEK - 1), previous: { from: addDays(from, -DAYS_PER_WEEK), to: addDays(today, -DAYS_PER_WEEK) } };
    }
    if (period === "month") {
      return {
        from: dayKey(new Date(year, month, 1)),
        to: lastDayOfMonth(year, month),
        previous: { from: dayKey(new Date(year, month - 1, 1)), to: sameDayIn(year, month - 1, day) },
      };
    }
    if (period === "year") {
      return { from: `${year}-01-01`, to: `${year}-12-31`, previous: { from: `${year - 1}-01-01`, to: sameDayIn(year - 1, month, day) } };
    }
    return { from: firstDay && firstDay < today ? firstDay : today, to: today, previous: null };
  }

  function exactRange(start, end) {
    return { from: dayKey(start), to: dayKey(new Date(end - 1)), start, end };
  }

  function planWeekRange(week, now) {
    const weekMs = week.end - week.start;
    return { ...exactRange(week.start, week.end), previous: exactRange(new Date(week.start - weekMs), new Date(now - weekMs)) };
  }

  function granularity(period, range) {
    if (period === "week" || period === "month") return "day";
    if (period === "year") return "week";
    return daysBetween(weekStart(range.from), range.to).length > MAX_WEEKLY_BUCKETS * DAYS_PER_WEEK ? "month" : "week";
  }

  function bucketKey(day, unit) {
    if (unit === "week") return weekStart(day);
    if (unit === "month") return monthStart(day);
    return day;
  }

  function bucketKeys(range, unit) {
    return [...new Set(daysBetween(range.from, range.to).map((day) => bucketKey(day, unit)))];
  }

  function buckets(items, range, unit, measure) {
    const byKey = groupBy(items, (item) => bucketKey(item.day, unit));
    return bucketKeys(range, unit).map((key) => ({ key, total: measure(byKey.get(key) ?? []) }));
  }

  function countBy(items, key) {
    const counts = new Map();
    for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  }

  function groupBy(items, key) {
    const groups = new Map();
    for (const item of items) {
      const group = groups.get(key(item));
      if (group) group.push(item);
      else groups.set(key(item), [item]);
    }
    return groups;
  }

  function maxBy(items, score) {
    let best = null;
    for (const item of items) if (best === null || score(item) > score(best)) best = item;
    return best;
  }

  const distinct = (items, key) => new Set(items.map(key)).size;

  function median(values) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function inPeriod(date, range) {
    if (range.start) return date >= range.start && date < range.end;
    const day = dayKey(date);
    return day >= range.from && day <= range.to;
  }

  const inRange = (items, range) => items.filter((item) => inPeriod(item.date, range));

  function forRepo(items, repo) {
    if (repo === ALL_REPOS) return items;
    if (repo === OTHER_REPOS) return items.filter((item) => !item.repo);
    return items.filter((item) => item.repo === repo);
  }

  const repoUrl = (repo) => (repo === ALL_REPOS || repo === OTHER_REPOS ? null : `https://${repo}`);

  const NO_REPO_CHOICES = Object.freeze({ archived: [], deleted: [] });
  const isKeyList = (value) => Array.isArray(value) && value.every((key) => typeof key === "string");
  const withKey = (keys, key) => (keys.includes(key) ? keys : [...keys, key]);
  const withoutKey = (keys, key) => keys.filter((kept) => kept !== key);

  function parseRepoChoices(stored) {
    try {
      const choices = JSON.parse(stored);
      return isKeyList(choices?.archived) && isKeyList(choices?.deleted) ? { archived: choices.archived, deleted: choices.deleted } : NO_REPO_CHOICES;
    } catch {
      return NO_REPO_CHOICES;
    }
  }

  const archiveRepo = (choices, key) => ({ archived: withKey(choices.archived, key), deleted: choices.deleted });
  const unarchiveRepo = (choices, key) => ({ archived: withoutKey(choices.archived, key), deleted: choices.deleted });
  const deleteRepo = (choices, key) => ({ archived: withoutKey(choices.archived, key), deleted: withKey(choices.deleted, key) });

  function repoLists(repos, choices) {
    const shown = repos.filter((repo) => !choices.deleted.includes(repo.key));
    return { active: shown.filter((repo) => !choices.archived.includes(repo.key)), archived: shown.filter((repo) => choices.archived.includes(repo.key)) };
  }

  const withoutRepos = (items, deleted) => items.filter((item) => !item.repo || !deleted.includes(item.repo));

  function delta(current, previous) {
    return previous === 0 ? null : (current - previous) / previous;
  }

  function stamp(date) {
    return { date, day: dayKey(date), hour: date.getHours(), minuteOfDay: date.getHours() * 60 + date.getMinutes(), weekday: weekdayOf(date) };
  }

  function heatmap(items) {
    const cells = Array.from({ length: DAYS_PER_WEEK }, () => new Array(HOURS_PER_DAY).fill(0));
    for (const item of items) cells[item.weekday][item.hour] += 1;
    return cells;
  }

  function longestStreak(days) {
    const sorted = [...new Set(days)].sort();
    let best = 0;
    let current = 0;
    sorted.forEach((day, i) => {
      current = i > 0 && addDays(sorted[i - 1], 1) === day ? current + 1 : 1;
      best = Math.max(best, current);
    });
    return best;
  }

  function toSkillEvent(raw) {
    return { ...stamp(new Date(raw.ts)), skill: raw.skill, trigger: raw.trigger, agent: raw.agent ?? null, session: raw.session, repo: raw.repo ?? null };
  }

  function skillSummary(events) {
    const sessions = distinct(events, (e) => e.session);
    return {
      uses: events.length,
      sessions,
      skills: distinct(events, (e) => e.skill),
      activeDays: distinct(events, (e) => e.day),
      usesPerSession: sessions === 0 ? 0 : events.length / sessions,
    };
  }

  function skillRanking(events) {
    return [...groupBy(events, (e) => e.skill)]
      .map(([skill, uses]) => ({
        skill,
        total: uses.length,
        byTrigger: new Map(countBy(uses, (e) => e.trigger)),
        firstDay: uses.reduce((first, e) => (e.day < first ? e.day : first), uses[0].day),
        lastDay: uses.reduce((last, e) => (e.day > last ? e.day : last), uses[0].day),
      }))
      .sort((a, b) => b.total - a.total || a.skill.localeCompare(b.skill));
  }

  function countRecord(id, items) {
    return items.length > 0 && { id, count: items.length };
  }

  function sessionDays(events) {
    return [...groupBy(events, (e) => `${e.session}|${e.day}`).values()].map((uses) => ({
      day: uses[0].day,
      spanMs: Math.max(...uses.map((e) => e.date)) - Math.min(...uses.map((e) => e.date)),
    }));
  }

  function discovery(events, allEvents) {
    const firsts = [...groupBy(allEvents, (e) => e.skill)].map(([skill, uses]) => ({ skill, first: maxBy(uses, (e) => -e.date) }));
    const inPeriod = new Set(events);
    const newest = maxBy(firsts.filter(({ first }) => inPeriod.has(first)), ({ first }) => first.date);
    return newest && { id: "discovery", skill: newest.skill, day: newest.first.day };
  }

  function skillRecords(events, allEvents) {
    if (events.length === 0) return [];
    const minutesAfterNightEnd = (e) => (e.minuteOfDay - NIGHT_END_HOUR * 60 + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const latest = maxBy(events, minutesAfterNightEnd);
    const longest = maxBy(sessionDays(events), (s) => s.spanMs);
    const [hungriestSession, hungriestCount] = countBy(events, (e) => e.session)[0];
    const hungriestDay = events.find((e) => e.session === hungriestSession).day;
    const [busiestDay, busiestCount] = countBy(events, (e) => e.day)[0];
    const [favourite, favouriteCount] = countBy(events, (e) => e.skill)[0];
    const subagentLoads = events.filter((e) => e.agent).length;
    return [
      countRecord("nightOwl", events.filter((e) => e.hour < NIGHT_END_HOUR)),
      countRecord("earlyBird", events.filter((e) => e.hour >= NIGHT_END_HOUR && e.hour < EARLY_END_HOUR)),
      { id: "lastLight", minuteOfDay: latest.minuteOfDay, day: latest.day },
      countRecord("weekend", events.filter((e) => e.weekday >= FIRST_WEEKEND_DAY)),
      longest.spanMs > 0 && { id: "marathon", spanMs: longest.spanMs, day: longest.day },
      { id: "appetite", count: hungriestCount, day: hungriestDay },
      { id: "busiestDay", count: busiestCount, day: busiestDay },
      { id: "streak", count: longestStreak(events.map((e) => e.day)) },
      { id: "favourite", skill: favourite, share: favouriteCount / events.length },
      subagentLoads > 0 && { id: "subagents", share: subagentLoads / events.length },
      countRecord("handmade", events.filter((e) => e.trigger === "user")),
      discovery(events, allEvents),
    ].filter(Boolean);
  }

  return {
    ALL_REPOS,
    OTHER_REPOS,
    NIGHT_END_HOUR,
    EARLY_END_HOUR,
    HOURS_PER_DAY,
    DAYS_PER_WEEK,
    sum,
    dayKey,
    parseDay,
    addDays,
    daysBetween,
    weekdayOf,
    weekStart,
    periodRange,
    planWeekRange,
    granularity,
    bucketKeys,
    buckets,
    countBy,
    groupBy,
    maxBy,
    distinct,
    median,
    inPeriod,
    inRange,
    forRepo,
    repoUrl,
    NO_REPO_CHOICES,
    parseRepoChoices,
    archiveRepo,
    unarchiveRepo,
    deleteRepo,
    repoLists,
    withoutRepos,
    delta,
    stamp,
    heatmap,
    longestStreak,
    toSkillEvent,
    skillSummary,
    skillRanking,
    skillRecords,
  };
})();
