"use strict";

const ClaudeStats = (() => {
  const TOKEN_FIELDS = [
    ["input", "input"],
    ["output", "output"],
    ["cacheRead", "cache_read"],
    ["cacheCreation", "cache_creation"],
  ];
  const DEFAULT_BRANCHES = ["main", "master", "develop"];
  const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"];
  const NO_TOKENS = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0 };
  const { sum } = Stats;

  function tokensOf(counters) {
    const tokens = Object.fromEntries(TOKEN_FIELDS.map(([name, field]) => [name, counters[field] ?? 0]));
    return { ...tokens, total: sum(Object.values(tokens)) };
  }

  function addTokens(a, b) {
    return Object.fromEntries(Object.keys(a).map((name) => [name, a[name] + b[name]]));
  }

  function toSession(raw) {
    const date = new Date(raw.start);
    const tokensByModel = Object.entries(raw.models ?? {}).map(([model, counters]) => [model, tokensOf(counters)]);
    const heaviest = Stats.maxBy(tokensByModel, ([, tokens]) => tokens.output);
    return {
      ...Stats.stamp(date),
      id: raw.session_id,
      durationMs: new Date(raw.end) - date,
      repo: raw.repo ?? null,
      branch: raw.branch,
      entrypoint: raw.entrypoint ?? null,
      prompts: raw.prompts ?? 0,
      tokens: tokensByModel.reduce((total, [, tokens]) => addTokens(total, tokens), NO_TOKENS),
      tokensByModel: new Map(tokensByModel),
      model: heaviest ? heaviest[0] : null,
      outputByEffort: raw.output_by_effort ?? {},
      cost: raw.cost_usd ?? null,
      linesAdded: raw.lines_added ?? null,
      linesRemoved: raw.lines_removed ?? null,
      tools: raw.tools ?? {},
      subagents: raw.subagents ?? {},
      cacheWrites: raw.cache_writes ?? {},
      context: raw.context ?? null,
      recaches: (raw.recaches ?? []).map((recache) => ({ ...recache, date: new Date(recache.ts) })),
    };
  }

  const sessions = (raws) => raws.map(toSession);

  function cacheHitRate(tokens) {
    const read = tokens.input + tokens.cacheRead + tokens.cacheCreation;
    return read === 0 ? null : tokens.cacheRead / read;
  }

  function usageCounts(sessions, field) {
    const counts = new Map();
    for (const session of sessions) for (const [name, count] of Object.entries(session[field])) counts.set(name, (counts.get(name) ?? 0) + count);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  function outputByModel(sessions) {
    const output = new Map();
    for (const session of sessions) for (const [model, tokens] of session.tokensByModel) output.set(model, (output.get(model) ?? 0) + tokens.output);
    return [...output].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  function effortRank(effort) {
    const rank = EFFORT_LEVELS.indexOf(effort);
    return rank === -1 ? EFFORT_LEVELS.length : rank;
  }

  function measuredEfforts(sessions) {
    const measured = new Map();
    for (const session of sessions) {
      for (const [model, efforts] of Object.entries(session.outputByEffort)) {
        const own = measured.get(model) ?? new Map();
        for (const [effort, output] of Object.entries(efforts)) own.set(effort, (own.get(effort) ?? 0) + output);
        measured.set(model, own);
      }
    }
    return measured;
  }

  function effortByModel(sessions) {
    const measured = measuredEfforts(sessions);
    return outputByModel(sessions).map(([model, output]) => {
      const efforts = [...(measured.get(model) ?? [])].sort((a, b) => effortRank(a[0]) - effortRank(b[0]) || a[0].localeCompare(b[0]));
      return { model, output, efforts, unmeasured: Math.max(0, output - sum(efforts.map(([, tokens]) => tokens))) };
    });
  }

  function measuredSum(values) {
    const measured = values.filter((value) => value !== null);
    return measured.length === 0 ? null : sum(measured);
  }

  const totalTokens = (sessions) => sessions.reduce((total, session) => addTokens(total, session.tokens), NO_TOKENS);

  function claudeSummary(sessions) {
    return {
      medianDurationMs: Stats.median(sessions.map((s) => s.durationMs)),
      cacheHitRate: cacheHitRate(totalTokens(sessions)),
      cost: measuredSum(sessions.map((s) => s.cost)),
    };
  }

  function linkSessions(sessions, pullRequests) {
    const byBranch = Stats.groupBy(
      pullRequests.filter((pr) => pr.repo && !DEFAULT_BRANCHES.includes(pr.headRef)),
      (pr) => `${pr.repo} ${pr.headRef}`,
    );
    for (const candidates of byBranch.values()) candidates.sort((a, b) => a.createdAt - b.createdAt);
    const links = new Map();
    for (const session of sessions) {
      if (!session.repo || !session.branch || DEFAULT_BRANCHES.includes(session.branch)) continue;
      const candidates = byBranch.get(`${session.repo} ${session.branch}`) ?? [];
      const target = candidates.find((pr) => pr.closedAt === null || pr.closedAt >= session.date);
      if (target) links.set(target.id, [...(links.get(target.id) ?? []), session]);
    }
    return links;
  }

  function crossStats(merged, links) {
    if (merged.length === 0) return { linkedShare: null, outputPerLine: null, mostExpensive: null, leastExpensive: null };
    const usages = merged
      .filter((pr) => links.has(pr.id))
      .map((pr) => {
        const linked = links.get(pr.id);
        return { pr, sessions: linked.length, outputTokens: totalTokens(linked).output, cost: measuredSum(linked.map((s) => s.cost)) };
      });
    const lines = sum(usages.map((usage) => usage.pr.additions + usage.pr.deletions));
    const priced = usages.filter((usage) => usage.cost !== null);
    return {
      linkedShare: usages.length / merged.length,
      outputPerLine: lines === 0 ? null : sum(usages.map((usage) => usage.outputTokens)) / lines,
      mostExpensive: Stats.maxBy(priced, (usage) => usage.cost),
      leastExpensive: Stats.maxBy(priced, (usage) => -usage.cost),
    };
  }

  const MTOK = 1000000;
  const FIVE_MINUTES_S = 5 * 60;
  const ONE_HOUR_S = 3600;
  // Per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (December 2026).
  // Haiku 5.5 is priced at its rate for prompts up to 100,000 tokens.
  const PRICES = {
    "claude-fable-5-2": { input: 8, write5m: 10, write1h: 16, read: 0.2, output: 40 },
    "claude-opus-5-5": { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
    "claude-opus-5": { input: 5, write5m: 6.25, write1h: 10, read: 0.5, output: 25 },
    "claude-sonnet-5-5": { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
    "claude-sonnet-5": { input: 2, write5m: 2.5, write1h: 4, read: 0.2, output: 10 },
    "claude-haiku-5-5": { input: 0.1, write5m: 0.125, write1h: 0.2, read: 0.01, output: 0.5 },
    "claude-haiku-4-5": { input: 1, write5m: 1.25, write1h: 2, read: 0.1, output: 5 },
  };
  const PRICED_MODELS = Object.keys(PRICES).sort((a, b) => b.length - a.length);

  function priceOf(model) {
    const known = PRICED_MODELS.find((prefix) => model === prefix || model.startsWith(`${prefix}-`));
    return known ? PRICES[known] : null;
  }

  function tokenCosts(sessions) {
    const costs = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let unpricedTokens = 0;
    for (const session of sessions) {
      for (const [model, tokens] of session.tokensByModel) {
        const price = priceOf(model);
        if (!price) {
          unpricedTokens += tokens.total;
          continue;
        }
        const split = session.cacheWrites[model] ?? {};
        const fiveMinutes = split["5m"] ?? 0;
        const oneHour = split["1h"] ?? 0;
        const unsplit = Math.max(0, tokens.cacheCreation - fiveMinutes - oneHour);
        costs.input += (tokens.input * price.input) / MTOK;
        costs.output += (tokens.output * price.output) / MTOK;
        costs.cacheRead += (tokens.cacheRead * price.read) / MTOK;
        costs.cacheWrite += ((fiveMinutes + unsplit) * price.write5m + oneHour * price.write1h) / MTOK;
      }
    }
    return { ...costs, total: costs.input + costs.output + costs.cacheRead + costs.cacheWrite, unpricedTokens };
  }

  function recacheCost(recache) {
    const price = priceOf(recache.model);
    return price ? (recache.tokens * price.write1h) / MTOK : 0;
  }

  const allRecaches = (sessions) => sessions.flatMap((s) => s.recaches);

  function cacheSummary(sessions) {
    const recaches = allRecaches(sessions);
    const contexts = sessions.map((s) => s.context).filter(Boolean);
    const replies = sum(contexts.map((c) => c.replies));
    return {
      recaches: recaches.length,
      recacheTokens: sum(recaches.map((r) => r.tokens)),
      recacheCost: sum(recaches.map(recacheCost)),
      medianStart: Stats.median(contexts.map((c) => c.start)),
      peak: contexts.length === 0 ? null : Math.max(...contexts.map((c) => c.peak)),
      averageContext: replies === 0 ? null : sum(contexts.map((c) => c.total)) / replies,
    };
  }

  const IDLE_GROUPS = [
    { key: "under5m", below: FIVE_MINUTES_S },
    { key: "under1h", below: ONE_HOUR_S },
    { key: "over1h", below: Infinity },
  ];

  function recachesByIdle(sessions) {
    const recaches = allRecaches(sessions);
    return IDLE_GROUPS.map((group, i) => {
      const floor = i === 0 ? 0 : IDLE_GROUPS[i - 1].below;
      const own = recaches.filter((r) => r.idle_s >= floor && r.idle_s < group.below);
      return { key: group.key, count: own.length, tokens: sum(own.map((r) => r.tokens)) };
    });
  }

  function costliestRecache(sessions) {
    const best = Stats.maxBy(
      sessions.flatMap((s) => s.recaches.map((r) => ({ ...r, cost: recacheCost(r) }))),
      (r) => r.cost,
    );
    return best && best.cost > 0 && { id: "costliestRecache", cost: best.cost, tokens: best.tokens, idleS: best.idle_s, day: Stats.dayKey(best.date) };
  }

  function sessionRecord(id, session, measure) {
    return session && { id, ...measure(session), day: session.day };
  }

  const subagentCount = (session) => sum(Object.values(session.subagents));

  function claudeRecords(sessions) {
    if (sessions.length === 0) return [];
    const night = sessions.filter((s) => s.hour < Stats.NIGHT_END_HOUR);
    const [busiestDay, busiestCount] = Stats.countBy(sessions, (s) => s.day)[0];
    const conductor = Stats.maxBy(sessions, subagentCount);
    const widest = Stats.maxBy(sessions.filter((s) => s.context), (s) => s.context.peak);
    return [
      sessionRecord("longestSession", Stats.maxBy(sessions, (s) => s.durationMs), (s) => ({ durationMs: s.durationMs })),
      sessionRecord("chattiest", Stats.maxBy(sessions, (s) => s.prompts), (s) => ({ prompts: s.prompts })),
      sessionRecord("biggestOutput", Stats.maxBy(sessions, (s) => s.tokens.output), (s) => ({ tokens: s.tokens.output })),
      sessionRecord("bigSpender", Stats.maxBy(sessions.filter((s) => s.cost !== null), (s) => s.cost), (s) => ({ cost: s.cost })),
      subagentCount(conductor) > 0 && sessionRecord("mostSubagents", conductor, (s) => ({ count: subagentCount(s) })),
      sessionRecord("biggestContext", widest, (s) => ({ tokens: s.context.peak })),
      costliestRecache(sessions),
      { id: "busiestDay", count: busiestCount, day: busiestDay },
      { id: "streak", count: Stats.longestStreak(sessions.map((s) => s.day)) },
      night.length > 0 && { id: "nightSessions", count: night.length },
    ].filter(Boolean);
  }

  function outputMeasure(own) {
    return sum(own.map((s) => s.tokens.output));
  }

  const WEEK_MS = 7 * 24 * 3600 * 1000;
  const FIVE_HOURS_MS = 5 * 3600 * 1000;
  const HOUR_MS = 3600 * 1000;
  const WEEK_HOURS = WEEK_MS / HOUR_MS;
  const PLAN_CAP = 100;
  const MIN_MEASURED_FOR_PROJECTION_MS = 12 * HOUR_MS;
  const MIN_GAIN_FOR_RATE = 5;

  function limitWindows(points) {
    return [...Stats.groupBy(points, (p) => p.resetsAt).values()]
      .map((own) => {
        const unique = [...new Map(own.map((p) => [`${p.ts} ${p.used}`, { date: new Date(p.ts), used: p.used }])).values()];
        const sorted = unique.sort((a, b) => a.date - b.date);
        const end = new Date(own[0].resetsAt * 1000);
        return { start: new Date(end - WEEK_MS), end, points: sorted, last: sorted[sorted.length - 1].used };
      })
      .sort((a, b) => a.end - b.end);
  }

  function limitPace(window, now) {
    return Math.min(PLAN_CAP, Math.max(0, ((now - window.start) / WEEK_MS) * PLAN_CAP));
  }

  function limitProjection(window, now) {
    const latest = window.points[window.points.length - 1];
    const measured = latest.date - window.start;
    if (now >= window.end || measured < MIN_MEASURED_FOR_PROJECTION_MS) return null;
    return (latest.used / measured) * WEEK_MS;
  }

  function usedAt(window, date) {
    const known = window.points.filter((p) => p.date <= date);
    return known.length === 0 ? null : known[known.length - 1].used;
  }

  function averageWeekCurve(windows) {
    return Array.from({ length: WEEK_HOURS + 1 }, (_, hour) => {
      const known = windows.map((w) => usedAt(w, new Date(w.start.getTime() + hour * HOUR_MS))).filter((used) => used !== null);
      return known.length === 0 ? null : sum(known) / known.length;
    });
  }

  function currentPlanWeek(windows, now) {
    if (windows.length === 0) return null;
    const latestEnd = windows[windows.length - 1].end.getTime();
    const weeksPast = Math.max(0, Math.floor((now - latestEnd) / WEEK_MS) + 1);
    const end = new Date(latestEnd + weeksPast * WEEK_MS);
    return { start: new Date(end - WEEK_MS), end };
  }

  function finishedWindows(windows, range, now) {
    return windows.filter((w) => w.end <= now && Stats.inPeriod(w.end, range));
  }

  function overlapShare(session, from, to) {
    const start = session.date.getTime();
    if (session.durationMs <= 0) return start >= from.getTime() && start <= to.getTime() ? 1 : 0;
    return Math.max(0, Math.min(start + session.durationMs, to.getTime()) - Math.max(start, from.getTime())) / session.durationMs;
  }

  function measuredSpend(window, sessions) {
    const first = window.points[0];
    const last = window.points[window.points.length - 1];
    const gain = last.used - first.used;
    const costs = sessions
      .filter((s) => s.cost !== null)
      .map((s) => s.cost * overlapShare(s, first.date, last.date))
      .filter((cost) => cost > 0);
    return gain < MIN_GAIN_FOR_RATE || costs.length === 0 ? null : { cost: sum(costs), gain };
  }

  function planWeeks(windows, sessions) {
    const spends = windows.map((window) => ({ window, spend: measuredSpend(window, sessions) }));
    const measured = spends.filter(({ spend }) => spend !== null);
    const pooledRate = measured.length === 0 ? null : sum(measured.map(({ spend }) => spend.cost)) / sum(measured.map(({ spend }) => spend.gain));
    return spends.map(({ window, spend }) => {
      const capped = window.points.find((p) => p.used >= PLAN_CAP);
      const rate = spend ? spend.cost / spend.gain : pooledRate;
      return {
        start: window.start,
        end: window.end,
        final: window.last,
        cappedAt: capped ? capped.date : null,
        blockedMs: capped ? window.end - capped.date : null,
        dollarsPerPercent: rate,
        isPooledRate: !spend && rate !== null,
        wastedDollars: rate === null ? null : Math.max(0, PLAN_CAP - window.last) * rate,
      };
    });
  }

  function average(values) {
    return values.length === 0 ? null : sum(values) / values.length;
  }

  function planSummary(weeks) {
    const blocked = weeks.map((w) => w.blockedMs).filter((ms) => ms !== null);
    const wasted = weeks.map((w) => w.wastedDollars).filter((dollars) => dollars !== null);
    return {
      weeks: weeks.length,
      averageFinal: average(weeks.map((w) => w.final)),
      cappedWeeks: blocked.length,
      averageBlockedMs: average(blocked),
      averageWastedDollars: average(wasted),
      totalWastedDollars: measuredSum(wasted),
    };
  }

  function fiveHourWindows(points) {
    const withWindow = points.filter((p) => p.fiveHour);
    return [...Stats.groupBy(withWindow, (p) => p.fiveHour.resetsAt).values()]
      .map((own) => {
        const end = new Date(own[0].fiveHour.resetsAt * 1000);
        const start = new Date(end - FIVE_HOURS_MS);
        const peak = Math.max(...own.map((p) => p.fiveHour.used));
        return { start, end, day: Stats.dayKey(start), peak, isCapped: peak >= PLAN_CAP };
      })
      .sort((a, b) => a.start - b.start);
  }

  return {
    PLAN_CAP,
    WEEK_HOURS,
    EFFORT_LEVELS,
    sessions,
    cacheHitRate,
    usageCounts,
    outputByModel,
    effortByModel,
    measuredSum,
    totalTokens,
    claudeSummary,
    priceOf,
    tokenCosts,
    cacheSummary,
    recachesByIdle,
    linkSessions,
    crossStats,
    claudeRecords,
    outputMeasure,
    limitWindows,
    limitPace,
    limitProjection,
    averageWeekCurve,
    currentPlanWeek,
    finishedWindows,
    planWeeks,
    planSummary,
    fiveHourWindows,
  };
})();
