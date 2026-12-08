"use strict";

const PERIODS = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All time" },
];
const DEFAULT_PERIOD = "month";
const PARTS = [
  { value: "skills", label: "Skills" },
  { value: "claude", label: "Claude Code" },
  { value: "code", label: "Code" },
];
const DEFAULT_PART = "skills";
const THEMES = [
  { value: "light", label: "Light theme", icon: "sun" },
  { value: "dark", label: "Dark theme", icon: "moon" },
];
const DARK_SCHEME = "(prefers-color-scheme: dark)";
const CLAUDE_METRICS = [
  { value: "sessions", label: "Sessions" },
  { value: "output", label: "Output tokens" },
];
const CODE_METRICS = [
  { value: "commits", label: "Commits", noun: "commit" },
  { value: "merged", label: "Merged", noun: "merged request" },
  { value: "opened", label: "Opened", noun: "opened request" },
];
const PERIOD_NOUNS = { week: "last week", month: "last month", year: "last year" };
const THEME_STORAGE_KEY = "claude-stats-theme";
const REPO_CHOICES_STORAGE_KEY = "claude-stats-repos";
const HEAT_STEPS = 6;
const SKILLS_PREVIEW = 15;
const LIST_LIMIT = 8;
const RESIZE_DEBOUNCE_MS = 120;
const TIP_OFFSET = 14;
const TIP_MARGIN = 8;
const MAIN_CONVERSATION = "Main conversation";
const OTHER_REPOS_LABEL = "Others (no forge remote)";
const MINUTES_PER_DAY = 24 * 60;
const DAYS_THRESHOLD_MINUTES = 2 * MINUTES_PER_DAY;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_FULL_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ACCENT = "var(--series-1)";
const TRIGGER_SERIES = [
  { key: "model", name: "Loaded by Claude", color: "var(--series-1)" },
  { key: "user", name: "Typed with /", color: "var(--series-2)" },
];
const TRIGGER_NAMES = { model: "Loaded by Claude", user: "Typed with /" };
const FORGE_NAMES = { github: "GitHub", gitlab: "GitLab" };
const EFFORT_COLORS = { low: "var(--seq-1)", medium: "var(--seq-2)", high: "var(--seq-4)", xhigh: "var(--seq-5)", max: "var(--seq-6)" };
const UNKNOWN_EFFORT_COLOR = "var(--axis)";
const UNMEASURED_EFFORT = { key: "unmeasured", name: "unmeasured", color: "var(--series-other)" };
const API_COST_TIP = "Estimated at API prices by Claude Code. The plan is a subscription.";

const esc = Charts.escapeHtml;
const byId = (id) => document.getElementById(id);
const { sum } = Stats;
const sumOf = (items, value) => sum(items.map(value));

const allClaudeSessions = ClaudeStats.sessions(USAGE_DATA.sessions).sort((a, b) => a.date - b.date);
const limitWindows = ClaudeStats.limitWindows(USAGE_DATA.limits);
const fiveHourWindows = ClaudeStats.fiveHourWindows(USAGE_DATA.limits);
const repoNames = new Map(USAGE_DATA.repos.map((repo) => [repo.key, repo.name]));
let repoChoices = readRepoChoices();
let skillEvents;
let claudeSessions;
let pullRequests;
let codeActivity;
let firstDays;

function loadData() {
  const deleted = repoChoices.deleted;
  skillEvents = Stats.withoutRepos(USAGE_DATA.skills, deleted).map(Stats.toSkillEvent).sort((a, b) => a.date - b.date);
  claudeSessions = Stats.withoutRepos(allClaudeSessions, deleted);
  pullRequests = Stats.withoutRepos(USAGE_DATA.pullRequests, deleted).map(CodeStats.toPullRequest);
  codeActivity = CodeStats.activity(pullRequests, Stats.withoutRepos(USAGE_DATA.commits, deleted).map(CodeStats.toCommit));
  const codeEvents = CodeStats.EVENT_KINDS.flatMap((kind) => codeActivity[kind]);
  firstDays = {
    skills: skillEvents[0]?.day ?? null,
    claude: claudeSessions[0]?.day ?? null,
    code: codeEvents.map((e) => e.day).sort()[0] ?? null,
  };
}

const state = {
  part: DEFAULT_PART,
  repo: Stats.ALL_REPOS,
  period: DEFAULT_PERIOD,
  claudeMetric: "sessions",
  codeMetric: "commits",
  skillQuery: "",
  showAllSkills: false,
};
let currentView = null;

function number(n) {
  return n.toLocaleString("en-GB");
}

function decimal(n) {
  return n.toLocaleString("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function percent(ratio) {
  return `${Math.round(ratio * 100)} %`;
}

function compact(n) {
  return n.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 });
}

function dollars(amount) {
  return amount.toLocaleString("en-GB", { style: "currency", currency: "USD", maximumFractionDigits: amount < 10 ? 2 : 0 });
}

function countOf(n, noun) {
  return `${number(n)} ${noun}${n === 1 ? "" : "s"}`;
}

function shortDate(key) {
  const [, month, day] = key.split("-");
  return `${day}/${month}`;
}

function longDate(key) {
  return Stats.parseDay(key).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function clock(minuteOfDay) {
  return `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;
}

function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < DAYS_THRESHOLD_MINUTES) return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
  return `${Math.round(minutes / MINUTES_PER_DAY)} days`;
}

function moment(date) {
  return date.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function absent() {
  return `<span class="absent" aria-label="Not measured">-</span>`;
}

function measured(value, format) {
  return value === null ? absent() : format(value);
}

function repoLabel(repo) {
  return repo ? repoNames.get(repo) ?? repo : OTHER_REPOS_LABEL;
}

function today() {
  return Stats.dayKey(new Date());
}

function elapsed(days) {
  return days.filter((day) => day <= today());
}

function initSegmented(container, options, onSelect) {
  container.innerHTML = options.map((o) => `<button type="button" data-value="${esc(o.value)}" aria-pressed="false">${esc(o.label)}</button>`).join("");
  container.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-value]");
    if (button) onSelect(button.dataset.value);
  });
}

function syncSegmented(container, value) {
  for (const button of container.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.value === value));
}

function readHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (PERIODS.some((p) => p.value === params.get("period"))) state.period = params.get("period");
  if (PARTS.some((p) => p.value === params.get("view"))) state.part = params.get("view");
  const repo = params.get("repo");
  if (repo === Stats.OTHER_REPOS || (repoNames.has(repo) && !isDeleted(repo))) state.repo = repo;
}

function writeHash() {
  const params = new URLSearchParams({ view: state.part, period: state.period });
  if (state.repo !== Stats.ALL_REPOS) params.set("repo", state.repo);
  history.replaceState(null, "", `#${params}`);
}

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked (private window, file:// policy): the choice still applies for this visit.
  }
}

function readStoredTheme() {
  const stored = readStorage(THEME_STORAGE_KEY);
  return THEMES.some((t) => t.value === stored) ? stored : null;
}

function effectiveTheme() {
  return document.documentElement.dataset.theme ?? (matchMedia(DARK_SCHEME).matches ? "dark" : "light");
}

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  syncSegmented(byId("theme-control"), effectiveTheme());
}

function chooseTheme(theme) {
  writeStorage(THEME_STORAGE_KEY, theme);
  applyTheme(theme);
}

function readRepoChoices() {
  return Stats.parseRepoChoices(readStorage(REPO_CHOICES_STORAGE_KEY));
}

function isDeleted(repo) {
  return repoChoices.deleted.includes(repo);
}

function currentRange(firstDay) {
  const now = new Date();
  const planWeek = state.period === "week" && ClaudeStats.currentPlanWeek(limitWindows, now);
  return planWeek ? Stats.planWeekRange(planWeek, now) : Stats.periodRange(state.period, today(), firstDay);
}

function scopedView(items, firstDay, slice) {
  const range = currentRange(firstDay);
  const scope = (inRange) => slice(inRange, state.repo);
  return {
    range,
    unit: Stats.granularity(state.period, range),
    days: Stats.daysBetween(range.from, range.to),
    scoped: scope(Stats.inRange(items, range)),
    previous: range.previous && scope(Stats.inRange(items, range.previous)),
  };
}

function codeView() {
  const range = currentRange(firstDays.code);
  return {
    range,
    unit: Stats.granularity(state.period, range),
    days: Stats.daysBetween(range.from, range.to),
    scoped: CodeStats.forRepo(CodeStats.inRange(codeActivity, range), state.repo),
    previous: range.previous && CodeStats.forRepo(CodeStats.inRange(codeActivity, range.previous), state.repo),
  };
}

function buildView() {
  if (state.part === "skills") return scopedView(skillEvents, firstDays.skills, Stats.forRepo);
  if (state.part === "claude") return scopedView(claudeSessions, firstDays.claude, Stats.forRepo);
  return codeView();
}

function scopeLabel() {
  if (state.repo === Stats.ALL_REPOS) return "All repos";
  return repoLabel(state.repo === Stats.OTHER_REPOS ? null : state.repo);
}

function rangeStart(range) {
  return range.start ? moment(range.start) : longDate(range.from);
}

function rangeText(range) {
  return `${rangeStart(range)} to ${range.end ? moment(range.end) : longDate(range.to)}`;
}

function renderHeader(view) {
  const url = state.part === "code" ? Stats.repoUrl(state.repo) : null;
  const scope = url ? `<a class="repo-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(scopeLabel())}</a>` : esc(scopeLabel());
  byId("period-label").innerHTML = `${scope}, ${esc(rangeText(view.range))}`;
}

function deltaText(current, previous, view) {
  if (previous === null) return `since ${rangeStart(view.range)}`;
  const change = Stats.delta(current, previous);
  const versus = `vs ${PERIOD_NOUNS[state.period]} to date`;
  if (change === null) return `nothing ${versus}`;
  if (Math.abs(change) < 0.005) return `steady ${versus}`;
  return `<strong>${change > 0 ? "↑" : "↓"} ${percent(Math.abs(change))}</strong> ${versus}`;
}

function kpiCard({ label, value, delta, daily, tip }) {
  return `
    <div class="card kpi"${tip ? ` data-tip="${esc(tip)}"` : ""}>
      <span class="kpi-label">${label}</span>
      <span class="kpi-value">${value}</span>
      <span class="kpi-delta">${delta}</span>
      ${Charts.sparkline(daily)}
    </div>`;
}

function renderKpis(containerId, definitions, view) {
  const byDay = Stats.groupBy(view.scoped, (item) => item.day);
  byId(containerId).innerHTML = definitions
    .map((definition) => {
      const current = definition.measure(view.scoped);
      const previous = view.previous && definition.measure(view.previous);
      return kpiCard({
        label: definition.label,
        value: current === null ? absent() : definition.format(current),
        delta: current === null || previous === null ? deltaText(0, null, view) : deltaText(current, previous, view),
        daily: elapsed(view.days).map((day) => definition.measure(byDay.get(day) ?? []) ?? 0),
        tip: definition.tip?.(view.scoped),
      });
    })
    .join("");
}

function bucketTitle(key, unit) {
  if (unit === "week") return `Week of ${longDate(key)}`;
  if (unit === "month") return Stats.parseDay(key).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  return Stats.parseDay(key).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
}

function bucketLabel(key, unit) {
  return unit === "month" ? Stats.parseDay(key).toLocaleDateString("en-GB", { month: "short", year: "2-digit" }) : shortDate(key);
}

function unitName(unit) {
  return unit === "day" ? "day" : unit;
}

function renderColumns({ chartId, tableId, items, view, measure, format = number, noun, height }) {
  const buckets = Stats.buckets(items, view.range, view.unit, measure).map((b) => ({ ...b, values: new Map([["total", b.total]]) }));
  const series = [{ key: "total", name: noun, color: ACCENT }];
  byId(chartId).innerHTML = Charts.columnChart({
    buckets,
    series,
    width: byId(chartId).clientWidth,
    height,
    label: `${noun} per ${unitName(view.unit)}`,
    labelOf: (b) => bucketLabel(b.key, view.unit),
    formatTick: format,
    describe: (b) => `${bucketTitle(b.key, view.unit)}\n${format(b.total)} ${noun}`,
  });
  if (tableId) {
    byId(tableId).innerHTML = Charts.dataTable([view.unit === "day" ? "Day" : view.unit === "week" ? "Week of" : "Month", noun], buckets.map((b) => [bucketLabel(b.key, view.unit), format(b.total)]));
  }
}

function heatmap(containerId, items, noun) {
  byId(containerId).innerHTML = Charts.heatmap({
    cells: Stats.heatmap(items),
    dayNames: DAY_NAMES,
    steps: HEAT_STEPS,
    label: `${noun} per weekday and hour`,
    describe: (weekday, hour, count) => `${DAY_FULL_NAMES[weekday]}, ${hour}:00 to ${hour + 1}:00\n${countOf(count, noun)}`,
  });
}

function countRows(items, key, limit = LIST_LIMIT) {
  return Stats.countBy(items, key).slice(0, limit).map(([label, value]) => ({ label, value }));
}

function sumRows(items, key, value, limit = LIST_LIMIT) {
  const totals = new Map();
  for (const item of items) totals.set(key(item), (totals.get(key(item)) ?? 0) + value(item));
  return [...totals].sort((a, b) => b[1] - a[1]).slice(0, limit).filter(([, total]) => total > 0).map(([label, total]) => ({ label, value: total }));
}

function tile(label, value, hint) {
  return `
    <div class="tile">
      <span class="kpi-label">${label}</span>
      <span class="tile-value">${value}</span>
      <span class="muted">${hint}</span>
    </div>`;
}

function prLink(pr) {
  return `<a class="record-link" href="${esc(pr.url)}" target="_blank" rel="noopener noreferrer">${esc(`${repoLabel(pr.repo)}#${pr.number} ${pr.title}`)}</a>`;
}

function recordCard(record, copy) {
  const { title, value, detail } = copy(record);
  return `
    <article class="record">
      <span class="record-title">${esc(title)}</span>
      <span class="record-value">${esc(value)}</span>
      <span class="record-detail">${esc(detail)}</span>
      ${record.pr ? prLink(record.pr) : ""}
    </article>`;
}

function renderRecords(containerId, records, copies) {
  byId(containerId).innerHTML = records.length === 0 ? `<p class="muted">No record in this period.</p>` : records.map((record) => recordCard(record, copies[record.id])).join("");
}

const SKILL_KPIS = [
  { label: "Loads", measure: (events) => events.length, format: number },
  { label: "Sessions", measure: (events) => Stats.distinct(events, (e) => e.session), format: number },
  { label: "Distinct skills", measure: (events) => Stats.distinct(events, (e) => e.skill), format: number },
  { label: "Active days", measure: (events) => Stats.distinct(events, (e) => e.day), format: number },
  { label: "Loads per session", measure: (events) => Stats.skillSummary(events).usesPerSession, format: decimal },
];

const loads = (n) => countOf(n, "load");

const SKILL_RECORDS = {
  nightOwl: (r) => ({ title: "Night owl", value: loads(r.count), detail: "between midnight and 5:00" }),
  earlyBird: (r) => ({ title: "Early bird", value: loads(r.count), detail: "between 5:00 and 9:00" }),
  lastLight: (r) => ({ title: "Last light out", value: clock(r.minuteOfDay), detail: `latest load of the day, on ${longDate(r.day)}` }),
  weekend: (r) => ({ title: "Weekend? Never heard of it", value: loads(r.count), detail: "on Saturdays and Sundays" }),
  marathon: (r) => ({ title: "Marathon", value: duration(r.spanMs), detail: `between the first and last load of one session, on ${longDate(r.day)}` }),
  appetite: (r) => ({ title: "Big appetite", value: loads(r.count), detail: `in one session, on ${longDate(r.day)}` }),
  busiestDay: (r) => ({ title: "Busiest day", value: loads(r.count), detail: `on ${longDate(r.day)}` }),
  streak: (r) => ({ title: "Streak", value: countOf(r.count, "day"), detail: "in a row with at least one load" }),
  favourite: (r) => ({ title: "Favourite", value: r.skill, detail: `${percent(r.share)} of the loads` }),
  subagents: (r) => ({ title: "Delegator", value: percent(r.share), detail: "of the loads made by a subagent" }),
  handmade: (r) => ({ title: "Handmade", value: loads(r.count), detail: "typed with a slash" }),
  discovery: (r) => ({ title: "Latest discovery", value: r.skill, detail: `first loaded on ${longDate(r.day)}` }),
};

function skillLabel(skill) {
  const separator = skill.indexOf(":");
  return separator === -1 ? esc(skill) : `<span class="plugin">${esc(skill.slice(0, separator + 1))}</span>${esc(skill.slice(separator + 1))}`;
}

function triggerLines(byTrigger) {
  return TRIGGER_SERIES.map((s) => `${s.name}: ${number(byTrigger.get(s.key) ?? 0)}`).join("\n");
}

function renderSkillRanking(view) {
  const ranking = Stats.skillRanking(view.scoped).map((entry, i) => ({ ...entry, rank: i + 1 }));
  const query = state.skillQuery.trim().toLowerCase();
  const matches = query ? ranking.filter((r) => r.skill.toLowerCase().includes(query)) : ranking;
  const visible = query || state.showAllSkills ? matches : matches.slice(0, SKILLS_PREVIEW);
  const max = ranking[0].total;

  byId("skills-hint").textContent = `${countOf(ranking.length, "distinct skill")}. Click a skill for its detail.`;
  byId("skills-legend").innerHTML = TRIGGER_SERIES.map((s) => `<span class="legend-item"><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}</span>`).join("");
  byId("skills").innerHTML =
    visible.length === 0
      ? `<li class="muted">No skill contains "${esc(state.skillQuery.trim())}".</li>`
      : visible
          .map(
            (entry) => `
      <li class="skill-row" data-tip="${esc(`${entry.skill}\n${loads(entry.total)}\n${triggerLines(entry.byTrigger)}`)}">
        <span class="skill-rank">${entry.rank}</span>
        <button class="skill-name" type="button" data-skill="${esc(entry.skill)}">${skillLabel(entry.skill)}</button>
        ${Charts.stackedBar(TRIGGER_SERIES.map((s) => ({ value: entry.byTrigger.get(s.key) ?? 0, color: s.color })), max)}
        <span class="skill-total">${number(entry.total)}</span>
      </li>`,
          )
          .join("");

  const toggle = byId("skills-toggle");
  toggle.hidden = Boolean(query) || ranking.length <= SKILLS_PREVIEW;
  toggle.textContent = state.showAllSkills ? `Show the top ${SKILLS_PREVIEW} only` : `Show all ${ranking.length} skills`;
}

function renderSkillsPart(view) {
  const isEmpty = view.scoped.length === 0;
  byId("skills-empty").hidden = !isEmpty;
  byId("skills-content").hidden = isEmpty;
  if (isEmpty) return;
  const events = view.scoped;
  renderKpis("skills-kpis", SKILL_KPIS, view);
  byId("skills-activity-hint").textContent = `Skills loaded per ${unitName(view.unit)}, ${rangeText(view.range)}`;
  renderColumns({ chartId: "skills-activity-chart", tableId: "skills-activity-table", items: events, view, measure: (own) => own.length, noun: "loads" });
  heatmap("skills-heatmap", events, "load");
  renderSkillRanking(view);
  byId("skills-triggers").innerHTML = Charts.barList(
    countRows(events, (e) => e.trigger).map((row) => ({ ...row, label: TRIGGER_NAMES[row.label] ?? row.label })),
    events.length,
  );
  byId("skills-loaders").innerHTML = Charts.barList(countRows(events, (e) => e.agent ?? MAIN_CONVERSATION), events.length);
  byId("skills-repos").innerHTML = Charts.barList(countRows(events, (e) => repoLabel(e.repo)), events.length);
  renderRecords("skills-records", Stats.skillRecords(events, Stats.forRepo(skillEvents, state.repo)), SKILL_RECORDS);
}

const CLAUDE_KPIS = [
  { label: "Sessions", measure: (sessions) => sessions.length, format: number },
  { label: "Typed messages", measure: (sessions) => sumOf(sessions, (s) => s.prompts), format: number },
  {
    label: "Output tokens",
    measure: ClaudeStats.outputMeasure,
    format: compact,
    tip: (sessions) => `${number(ClaudeStats.outputMeasure(sessions))} output tokens, ${number(sumOf(sessions, (s) => s.tokens.total))} tokens in all, cache reads included`,
  },
  { label: "API cost (est.)", measure: (sessions) => sumOf(sessions, (s) => s.cost ?? 0), format: dollars, tip: () => API_COST_TIP },
  { label: "Lines written by Claude", measure: (sessions) => sumOf(sessions, (s) => s.linesAdded ?? 0), format: number },
  { label: "Median session", measure: (sessions) => ClaudeStats.claudeSummary(sessions).medianDurationMs, format: duration },
  { label: "Cache hit rate", measure: (sessions) => ClaudeStats.claudeSummary(sessions).cacheHitRate, format: percent, tip: () => "Share of the input tokens read from the prompt cache." },
];

const CLAUDE_RECORDS = {
  longestSession: (r) => ({ title: "Longest session", value: duration(r.durationMs), detail: `on ${longDate(r.day)}` }),
  chattiest: (r) => ({ title: "Chattiest", value: countOf(r.prompts, "message"), detail: `typed in one session, on ${longDate(r.day)}` }),
  biggestOutput: (r) => ({ title: "Token ogre", value: `${compact(r.tokens)} tokens`, detail: `of output in one session, on ${longDate(r.day)}` }),
  bigSpender: (r) => ({ title: "Priciest session", value: dollars(r.cost), detail: `at API prices, on ${longDate(r.day)}` }),
  mostSubagents: (r) => ({ title: "Site manager", value: countOf(r.count, "subagent"), detail: `started in one session, on ${longDate(r.day)}` }),
  busiestDay: (r) => ({ title: "Busiest day", value: countOf(r.count, "session"), detail: `on ${longDate(r.day)}` }),
  streak: (r) => ({ title: "Streak", value: countOf(r.count, "day"), detail: "in a row with at least one session" }),
  nightSessions: (r) => ({ title: "Insomniac", value: countOf(r.count, "session"), detail: "started between midnight and 5:00" }),
  biggestContext: (r) => ({ title: "Widest context", value: `${compact(r.tokens)} tokens`, detail: `at the peak of one session, on ${longDate(r.day)}` }),
  costliestRecache: (r) => ({ title: "Priciest re-cache", value: dollars(r.cost), detail: `${compact(r.tokens)} tokens written again after ${duration(r.idleS * 1000)} idle, on ${longDate(r.day)}` }),
};

function planHint(window, now) {
  if (now >= window.end) return `Latest measured week, ended ${moment(window.end)}`;
  const projection = ClaudeStats.limitProjection(window, now);
  const projected = projection === null ? "" : `, projected ${Math.round(projection)} %`;
  return `Steady pace ${Math.round(ClaudeStats.limitPace(window, now))} %${projected}, resets ${moment(window.end)}`;
}

function renderPlanCurrent() {
  const window = limitWindows[limitWindows.length - 1];
  byId("plan-missing").hidden = Boolean(window);
  if (!window) {
    byId("plan-current").innerHTML = "";
    return;
  }
  const now = new Date();
  byId("plan-current").innerHTML = `
    <div class="plan-head"><span class="muted">${esc(planHint(window, now))}</span><span class="plan-value">${Math.round(window.last)} %</span></div>
    <div class="chart" id="plan-current-chart"></div>`;
  const container = byId("plan-current-chart");
  container.innerHTML = Charts.windowChart({
    window,
    now,
    width: container.clientWidth,
    color: ACCENT,
    label: "Weekly plan usage",
    labelOfDay: (day) => day.toLocaleDateString("en-GB", { weekday: "short" }),
    describe: (point) => `${moment(point.date)}\n${Math.round(point.used)} % of the weekly plan`,
  });
}

function renderFiveHour(range) {
  const windows = fiveHourWindows.filter((w) => Stats.inPeriod(w.start, range));
  byId("five-hour-missing").hidden = windows.length > 0;
  byId("five-hour").hidden = windows.length === 0;
  if (windows.length === 0) return;
  const capped = windows.filter((w) => w.isCapped).length;
  const highest = Stats.maxBy(windows, (w) => w.peak);
  byId("five-hour").innerHTML = [
    tile("Windows", number(windows.length), "Five-hour windows with a measure."),
    tile("At the cap", `${capped} / ${windows.length}`, "Windows that reached 100 %."),
    tile("Average peak", `${Math.round(sumOf(windows, (w) => w.peak) / windows.length)} %`, "Highest measure of each window, on average."),
    tile("Highest peak", `${Math.round(highest.peak)} %`, `From ${moment(highest.start)}.`),
  ].join("");
}

function renderPlanHistory(range) {
  const windows = ClaudeStats.finishedWindows(limitWindows, range, new Date());
  byId("plan-history-missing").hidden = windows.length > 0;
  byId("plan-summary").hidden = windows.length === 0;
  byId("plan-curve-card").hidden = windows.length === 0;
  if (windows.length === 0) return;
  const weeks = ClaudeStats.planWeeks(windows, allClaudeSessions);
  const summary = ClaudeStats.planSummary(weeks);
  byId("plan-summary").innerHTML = [
    tile("Weeks", number(summary.weeks), "Plan weeks that ended in the period."),
    tile("End of week", `${Math.round(summary.averageFinal)} %`, "Last measure before the reset, on average."),
    tile("At the cap", `${summary.cappedWeeks} / ${summary.weeks}`, summary.averageBlockedMs === null ? "No week reached 100 %." : `Blocked ${duration(summary.averageBlockedMs)} before the reset, on average.`),
    tile("Unused", `${Math.round(ClaudeStats.PLAN_CAP - summary.averageFinal)} %`, "Left at the last measure, on average."),
    tile("Lost value", measured(summary.averageWastedDollars, dollars), summary.totalWastedDollars === null ? "Not enough priced sessions to estimate it." : `Per week, at API prices. ${dollars(summary.totalWastedDollars)} over the period.`),
  ].join("");

  const hours = ClaudeStats.WEEK_HOURS;
  const curve = ClaudeStats.averageWeekCurve(windows);
  const used = (value) => (value === null ? "not measured" : `${Math.round(value)} %`);
  const container = byId("plan-curve");
  container.innerHTML = Charts.weekCurveChart({
    series: [{ key: "average", name: "Average", color: ACCENT, values: curve }],
    hours,
    width: container.clientWidth,
    label: "Share of the plan used on average through the week",
    labelOfHour: (hour) => (hour % Stats.HOURS_PER_DAY === 0 && hour < hours ? `Day ${hour / Stats.HOURS_PER_DAY + 1}` : ""),
    describe: (hour) => `${Math.floor(hour / 24)} d ${hour % 24} h after the reset\nAverage: ${used(curve[hour])}\nSteady pace: ${Math.round((hour / hours) * ClaudeStats.PLAN_CAP)} %`,
  });
  byId("plan-history-table").innerHTML = Charts.dataTable(
    ["Week", "Last measure", "Cap reached", "Blocked", "Price of a point", "Lost value"],
    weeks.map((w) => [
      `${moment(w.start)} to ${moment(w.end)}`,
      `${Math.round(w.final)} %`,
      w.cappedAt === null ? "-" : moment(w.cappedAt),
      w.blockedMs === null ? "-" : duration(w.blockedMs),
      w.dollarsPerPercent === null ? "-" : `${dollars(w.dollarsPerPercent)}${w.isPooledRate ? " (average)" : ""}`,
      w.wastedDollars === null ? "-" : dollars(w.wastedDollars),
    ]),
  );
}

function effortSeries(rows) {
  const present = new Set(rows.flatMap((row) => row.efforts.map(([effort]) => effort)));
  const known = ClaudeStats.EFFORT_LEVELS.filter((effort) => present.has(effort));
  const unknown = [...present].filter((effort) => !ClaudeStats.EFFORT_LEVELS.includes(effort)).sort();
  const series = [...known, ...unknown].map((effort) => ({ key: effort, name: effort, color: EFFORT_COLORS[effort] ?? UNKNOWN_EFFORT_COLOR }));
  return rows.some((row) => row.unmeasured > 0) ? [...series, UNMEASURED_EFFORT] : series;
}

function effortValues(row) {
  return new Map([...row.efforts, [UNMEASURED_EFFORT.key, row.unmeasured]]);
}

function renderClaudeModels(sessions) {
  const rows = ClaudeStats.effortByModel(sessions).slice(0, LIST_LIMIT);
  const series = effortSeries(rows);
  const mainSessions = new Map(Stats.countBy(sessions.filter((s) => s.model), (s) => s.model));
  const max = rows[0]?.output ?? 0;
  const sessionsOf = (row) => countOf(mainSessions.get(row.model) ?? 0, "session");
  const share = (value, row) => (row.output === 0 ? "" : ` (${percent(value / row.output)})`);
  const describe = (row, values) =>
    `${row.model}\n${number(row.output)} output tokens, main model of ${sessionsOf(row)}\n${series
      .filter((s) => values.get(s.key) > 0)
      .map((s) => `${s.name}: ${number(values.get(s.key))}${share(values.get(s.key), row)}`)
      .join("\n")}`;

  byId("claude-models-legend").innerHTML = series.map((s) => `<span class="legend-item"><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}</span>`).join("");
  byId("claude-models").innerHTML =
    rows.length === 0
      ? `<li class="muted">Nothing in this period.</li>`
      : rows
          .map((row) => {
            const values = effortValues(row);
            return `
      <li class="model-row" data-tip="${esc(describe(row, values))}">
        <span class="model-name">${esc(row.model)}</span>
        ${Charts.stackedBar(series.map((s) => ({ value: values.get(s.key) ?? 0, color: s.color })), max)}
        <span class="model-total">${compact(row.output)}</span>
        <span class="model-sessions">${sessionsOf(row)}</span>
      </li>`;
          })
          .join("");
  byId("claude-models-table").innerHTML = Charts.dataTable(
    ["Model", ...series.map((s) => `Effort ${s.name}`), "Output tokens", "Main model of"],
    rows.map((row) => {
      const values = effortValues(row);
      return [row.model, ...series.map((s) => number(values.get(s.key) ?? 0)), number(row.output), sessionsOf(row)];
    }),
  );
}

function toolLabel(tool) {
  return tool.startsWith("mcp:") ? `MCP ${tool.slice(4)}` : tool;
}

function usageRows(sessions, field, labelOf) {
  return ClaudeStats.usageCounts(sessions, field).map(([name, value]) => ({ label: labelOf(name), value }));
}

const TOKEN_COST_ROWS = [
  ["output", "Output"],
  ["cacheWrite", "Cache writes"],
  ["cacheRead", "Cache reads"],
  ["input", "Uncached input"],
];
const IDLE_LABELS = { under5m: "Under 5 min", under1h: "5 min to 1 h", over1h: "Over 1 h (cache expired)" };

function renderTokensAndCache(sessions) {
  const cache = ClaudeStats.cacheSummary(sessions);
  const costs = ClaudeStats.tokenCosts(sessions);
  const tokens = ClaudeStats.totalTokens(sessions);
  byId("claude-cache-tiles").innerHTML = [
    tile("Re-caches", number(cache.recaches), "Replies that wrote their context to the cache again."),
    tile("Re-cached tokens", compact(cache.recacheTokens), `${measured(costs.cacheWrite > 0 ? cache.recacheCost / costs.cacheWrite : null, percent)} of the cache write cost.`),
    tile("Re-cache cost", dollars(cache.recacheCost), "At the one-hour cache write price of each model."),
    tile("Starting context", measured(cache.medianStart, (n) => `${compact(n)} tokens`), "Median context of a session's first reply: system prompt, CLAUDE.md, tools."),
    tile("Average context", measured(cache.averageContext, (n) => `${compact(n)} tokens`), "Read by each reply, on average."),
    tile("Peak context", measured(cache.peak, (n) => `${compact(n)} tokens`), "The widest context a reply read."),
    tile("Uncached input", compact(tokens.input), `${compact(tokens.cacheRead)} read from the cache, ${compact(tokens.cacheCreation)} written to it.`),
  ].join("");
  const costRows = TOKEN_COST_ROWS.map(([key, label]) => ({ label, value: costs[key] })).filter((row) => row.value > 0);
  const unpriced = costs.unpricedTokens > 0 ? `<p class="muted">${compact(costs.unpricedTokens)} tokens of models without a known price are left out.</p>` : "";
  byId("claude-token-costs").innerHTML = Charts.barList(costRows, costs.total, dollars) + unpriced;
  const idle = ClaudeStats.recachesByIdle(sessions).filter((group) => group.count > 0);
  byId("claude-recache-idle").innerHTML = Charts.barList(
    idle.map((group) => ({
      label: `${IDLE_LABELS[group.key]}, ${countOf(group.count, "re-cache")}`,
      value: group.tokens,
      tip: `${IDLE_LABELS[group.key]} idle: ${countOf(group.count, "re-cache")}, ${number(group.tokens)} tokens written again`,
    })),
    cache.recacheTokens,
    compact,
  );
}

function renderClaudeCross(view) {
  const merged = CodeStats.forRepo(CodeStats.inRange(codeActivity, view.range), state.repo).merged.map((e) => e.pr);
  const cross = ClaudeStats.crossStats(merged, ClaudeStats.linkSessions(Stats.forRepo(claudeSessions, state.repo), pullRequests));
  const expensiveHint = (usage) =>
    usage === null ? "No merged request linked to a priced session." : `${prLink(usage.pr)}${countOf(usage.sessions, "session")}, ${compact(usage.outputTokens)} output tokens.`;
  byId("claude-cross").innerHTML = [
    tile("With Claude", measured(cross.linkedShare, percent), "Of the merged requests had at least one session on their branch."),
    tile("Tokens per line", measured(cross.outputPerLine, decimal), "Output tokens per merged line, on those requests."),
    tile("Priciest", measured(cross.mostExpensive && cross.mostExpensive.cost, dollars), expensiveHint(cross.mostExpensive)),
    tile("Cheapest", measured(cross.leastExpensive && cross.leastExpensive.cost, dollars), expensiveHint(cross.leastExpensive)),
  ].join("");
}

function renderClaudePart(view) {
  renderPlanCurrent();
  renderFiveHour(view.range);
  renderPlanHistory(view.range);
  const sessions = view.scoped;
  const isEmpty = sessions.length === 0;
  byId("claude-empty").hidden = !isEmpty;
  byId("claude-content").hidden = isEmpty;
  if (isEmpty) return;
  renderKpis("claude-kpis", CLAUDE_KPIS, view);
  const isTokens = state.claudeMetric === "output";
  byId("claude-activity-hint").textContent = `${isTokens ? "Output tokens" : "Sessions started"} per ${unitName(view.unit)}, ${rangeText(view.range)}`;
  renderColumns({
    chartId: "claude-activity-chart",
    tableId: "claude-activity-table",
    items: sessions,
    view,
    measure: isTokens ? ClaudeStats.outputMeasure : (own) => own.length,
    format: isTokens ? compact : number,
    noun: isTokens ? "output tokens" : "sessions",
  });
  heatmap("claude-heatmap", sessions, "session");
  byId("claude-repos").innerHTML = Charts.barList(countRows(sessions, (s) => repoLabel(s.repo)), sessions.length);
  renderClaudeModels(sessions);
  const tools = usageRows(sessions, "tools", toolLabel);
  const subagents = usageRows(sessions, "subagents", (name) => name);
  byId("claude-tools").innerHTML = Charts.barList(tools.slice(0, LIST_LIMIT), sumOf(tools, (row) => row.value));
  byId("claude-subagents").innerHTML = Charts.barList(subagents.slice(0, LIST_LIMIT), sumOf(subagents, (row) => row.value));
  byId("claude-entrypoints").innerHTML = Charts.barList(countRows(sessions, (s) => s.entrypoint ?? "unknown"), sessions.length);
  renderTokensAndCache(sessions);
  renderClaudeCross(view);
  renderRecords("claude-records", ClaudeStats.claudeRecords(sessions), CLAUDE_RECORDS);
}

const CODE_KPIS = [
  { label: "Commits", kind: "commits", measure: (events) => events.length, format: number },
  { label: "Lines added", kind: "commits", measure: (events) => sumOf(events, (c) => c.additions), format: number, tip: () => "Lines my commits added, from local git." },
  { label: "Lines removed", kind: "commits", measure: (events) => sumOf(events, (c) => c.deletions), format: number, tip: () => "Lines my commits removed, from local git." },
  { label: "Requests opened", kind: "opened", measure: (events) => events.length, format: number, tip: () => "GitHub pull requests and GitLab merge requests I opened." },
  { label: "Requests merged", kind: "merged", measure: (events) => events.length, format: number },
  { label: "Reviews given", kind: "reviews", measure: (events) => events.length, format: number, tip: () => "My reviews and approvals on requests opened by others." },
];

const CODE_RECORDS = {
  biggestPr: (r) => ({ title: "Heavyweight", value: countOf(r.lines, "line"), detail: "changed in one merged request" }),
  fastestMerge: (r) => ({ title: "Quick draw", value: duration(r.ms), detail: "from opening to merge" }),
  longestWait: (r) => ({ title: "Patience", value: duration(r.ms), detail: "from opening to merge" }),
  mostDiscussed: (r) => ({ title: "Hot topic", value: countOf(r.count, "comment"), detail: "on one of my requests" }),
  cleaner: (r) => ({ title: "Spring cleaning", value: countOf(r.lines, "line"), detail: "more removed than added by my merged requests" }),
  biggestCommit: (r) => ({ title: "Big bang", value: countOf(r.lines, "line"), detail: `changed in one commit to ${repoLabel(r.repo)}, on ${longDate(r.day)}` }),
  busiestCommitDay: (r) => ({ title: "Busiest day", value: countOf(r.count, "commit"), detail: `on ${longDate(r.day)}` }),
  commitStreak: (r) => ({ title: "Streak", value: countOf(r.count, "day"), detail: "in a row with at least one commit" }),
  nightCommits: (r) => ({ title: "Moonlight commits", value: countOf(r.count, "commit"), detail: "between midnight and 5:00" }),
};

function renderCodeKpis(view) {
  byId("code-kpis").innerHTML = CODE_KPIS.map((definition) => {
    const own = view.scoped[definition.kind];
    const byDay = Stats.groupBy(own, (e) => e.day);
    const current = definition.measure(own);
    return kpiCard({
      label: definition.label,
      value: definition.format(current),
      delta: deltaText(current, view.previous && definition.measure(view.previous[definition.kind]), view),
      daily: elapsed(view.days).map((day) => definition.measure(byDay.get(day) ?? [])),
      tip: definition.tip?.(),
    });
  }).join("");
}

function renderLifecycle(view) {
  const measures = CodeStats.lifecycle(view.scoped);
  const waiting = Stats.forRepo(pullRequests, state.repo).filter((pr) => pr.isMine && (pr.state === "open" || pr.state === "draft"));
  const drafts = waiting.filter((pr) => pr.state === "draft").length;
  byId("lifecycle").innerHTML = [
    tile("First review", measured(measures.medianFirstReviewMs, duration), "Median wait for a review by someone else."),
    tile("Merge", measured(measures.medianMergeMs, duration), "Median time from opening to merge."),
    tile("No approval", measured(measures.unapprovedShare, percent), "Of the merged requests had no approval by someone else."),
    tile("CI green", measured(measures.greenShare, percent), "Of the merged requests passed their checks."),
    tile("Open now", number(waiting.length), drafts === 0 ? "My requests open right now." : `My requests open right now, ${countOf(drafts, "draft")}.`),
  ].join("");
}

function renderCodePart(view) {
  const activity = view.scoped;
  const isEmpty = CodeStats.EVENT_KINDS.every((kind) => activity[kind].length === 0);
  byId("code-empty").hidden = !isEmpty;
  byId("code-content").hidden = isEmpty;
  if (isEmpty) return;
  renderCodeKpis(view);
  const metric = CODE_METRICS.find((m) => m.value === state.codeMetric);
  byId("code-activity-hint").textContent = `${metric.label} per ${unitName(view.unit)}, ${rangeText(view.range)}`;
  renderColumns({ chartId: "code-activity-chart", tableId: "code-activity-table", items: activity[metric.value], view, measure: (own) => own.length, noun: `${metric.noun}s` });
  heatmap("commit-heatmap", activity.commits, "commit");
  renderLifecycle(view);
  byId("code-repos").innerHTML = Charts.barList(countRows(activity.commits, (c) => repoLabel(c.repo)), activity.commits.length);
  byId("pr-types").innerHTML = Charts.barList(countRows(activity.opened, (e) => e.pr.type), activity.opened.length);
  byId("pr-forges").innerHTML = Charts.barList(countRows(activity.opened, (e) => FORGE_NAMES[e.pr.forge] ?? e.pr.forge), activity.opened.length);
  renderRecords("code-records", CodeStats.codeRecords(activity), CODE_RECORDS);
}

const PART_RENDERERS = { skills: renderSkillsPart, claude: renderClaudePart, code: renderCodePart };

function render() {
  const view = buildView();
  currentView = view;
  renderHeader(view);
  for (const part of PARTS) byId(`part-${part.value}`).hidden = part.value !== state.part;
  PART_RENDERERS[state.part](view);
}

function renderFooter() {
  const when = (iso) => new Date(iso).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
  const synced = Object.entries(USAGE_DATA.forgesSyncedAt).map(([host, at]) => `${host} on ${when(at.replace(/Z$/, "+00:00"))}`);
  byId("footer").innerHTML =
    `Built on ${esc(when(USAGE_DATA.generatedAt))} from ${loads(skillEvents.length)}, ${countOf(claudeSessions.length, "session")}, ${countOf(codeActivity.commits.length, "commit")} and ${countOf(pullRequests.length, "request")}. ` +
    `${synced.length ? `Forges synced: ${esc(synced.join(", "))}.` : "No forge synced."} Run <code>make stats</code> from <code>~/.claude</code> to refresh.`;
}

const repoPicker = { query: "", showArchived: false };

function repoAction(action, icon, label, repo) {
  return `<button class="icon-action" type="button" data-action="${action}" data-repo="${esc(repo.key)}" aria-label="${esc(`${label} ${repo.name}`)}" title="${label}">${Icons.icon(icon)}</button>`;
}

function repoRow(key, name, tag, actions) {
  const isSelected = key === state.repo;
  return `
    <li class="picker-row${isSelected ? " selected" : ""}">
      <button class="picker-option" type="button" data-repo="${esc(key)}" aria-current="${isSelected}">
        <span class="picker-name">${esc(name)}</span>${tag ? `<span class="picker-tag">${esc(tag)}</span>` : ""}
      </button>
      ${actions ? `<span class="picker-actions">${actions}</span>` : ""}
    </li>`;
}

function forgeTag(repo) {
  return FORGE_NAMES[repo.forge] ?? repo.host;
}

function renderRepoPicker() {
  const { active, archived } = Stats.repoLists(USAGE_DATA.repos, repoChoices);
  const query = repoPicker.query.trim().toLowerCase();
  const matches = (name) => !query || name.toLowerCase().includes(query);
  const fixed = [
    [Stats.ALL_REPOS, "All repos"],
    [Stats.OTHER_REPOS, OTHER_REPOS_LABEL],
  ].filter(([, name]) => matches(name));
  const activeRows = active
    .filter((repo) => matches(repo.name))
    .map((repo) => repoRow(repo.key, repo.name, forgeTag(repo), repoAction("archive", "archive", "Archive", repo) + repoAction("delete", "trash", "Delete", repo)));
  const archivedRows = archived
    .filter((repo) => matches(repo.name))
    .map((repo) => repoRow(repo.key, repo.name, forgeTag(repo), repoAction("unarchive", "unarchive", "Unarchive", repo) + repoAction("delete", "trash", "Delete", repo)));
  const rows = [...fixed.map(([key, name]) => repoRow(key, name, null, null)), ...activeRows];
  byId("repo-list").innerHTML = rows.length === 0 ? `<li class="picker-empty muted">No repo matches.</li>` : rows.join("");
  const toggle = byId("archived-toggle");
  toggle.hidden = archived.length === 0;
  toggle.setAttribute("aria-expanded", String(repoPicker.showArchived));
  toggle.innerHTML = `${Icons.icon(repoPicker.showArchived ? "chevronDown" : "chevronRight")}Archived (${archived.length})`;
  const archivedList = byId("archived-list");
  archivedList.hidden = !repoPicker.showArchived || archived.length === 0;
  archivedList.innerHTML = archivedRows.length === 0 ? `<li class="picker-empty muted">No archived repo matches.</li>` : archivedRows.join("");
  byId("repo-button-label").textContent = scopeLabel();
}

function setPickerOpen(isOpen) {
  byId("repo-panel").hidden = !isOpen;
  byId("repo-button").setAttribute("aria-expanded", String(isOpen));
  if (isOpen) byId("repo-search").focus();
}

function selectRepo(repo) {
  state.repo = repo;
  writeHash();
  renderRepoPicker();
  setPickerOpen(false);
  byId("repo-button").focus();
  render();
}

function chooseForRepo(action, repo) {
  const name = repoLabel(repo);
  if (action === "delete" && !confirm(`Delete ${name} from the stats? Its activity leaves every view, All repos included. The page has no undo.`)) return;
  const change = { archive: Stats.archiveRepo, unarchive: Stats.unarchiveRepo, delete: Stats.deleteRepo }[action];
  repoChoices = change(repoChoices, repo);
  writeStorage(REPO_CHOICES_STORAGE_KEY, JSON.stringify(repoChoices));
  if (action === "delete") {
    loadData();
    if (state.repo === repo) state.repo = Stats.ALL_REPOS;
    writeHash();
    renderFooter();
    render();
  }
  renderRepoPicker();
}

function moveFocus(panel, step) {
  const options = [...panel.querySelectorAll(".picker-option")].filter((option) => option.offsetParent !== null);
  const next = options[options.indexOf(document.activeElement) + step] ?? options[step > 0 ? 0 : options.length - 1];
  next?.focus();
}

function wireRepoPicker() {
  const picker = byId("repo-picker");
  const panel = byId("repo-panel");
  byId("repo-button").addEventListener("click", () => setPickerOpen(panel.hidden));
  panel.addEventListener("click", (event) => {
    const action = event.target.closest("button[data-action]");
    if (action) return chooseForRepo(action.dataset.action, action.dataset.repo);
    const option = event.target.closest(".picker-option");
    if (option) selectRepo(option.dataset.repo);
  });
  byId("repo-search").addEventListener("input", (event) => {
    repoPicker.query = event.target.value;
    renderRepoPicker();
  });
  byId("archived-toggle").addEventListener("click", () => {
    repoPicker.showArchived = !repoPicker.showArchived;
    renderRepoPicker();
  });
  picker.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      setPickerOpen(false);
      byId("repo-button").focus();
    } else if (!panel.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      moveFocus(panel, event.key === "ArrowDown" ? 1 : -1);
    }
  });
  document.addEventListener("click", (event) => {
    if (!panel.hidden && !picker.contains(event.target)) setPickerOpen(false);
  });
}

function wireThemeControl() {
  const control = byId("theme-control");
  control.innerHTML = THEMES.map((t) => `<button type="button" data-value="${t.value}" aria-pressed="false" aria-label="${t.label}" title="${t.label}">${Icons.icon(t.icon)}</button>`).join("");
  control.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-value]");
    if (button) chooseTheme(button.dataset.value);
  });
  matchMedia(DARK_SCHEME).addEventListener("change", () => syncSegmented(control, effectiveTheme()));
}

function openSkill(skill) {
  const uses = currentView.scoped.filter((e) => e.skill === skill);
  const [entry] = Stats.skillRanking(uses);
  const dialog = byId("skill-dialog");
  byId("skill-dialog-title").textContent = skill;
  byId("skill-dialog-summary").textContent = `${loads(entry.total)} from ${longDate(entry.firstDay)} to ${longDate(entry.lastDay)}`;
  byId("skill-dialog-triggers").innerHTML = Charts.barList(
    TRIGGER_SERIES.map((s) => ({ label: s.name, value: entry.byTrigger.get(s.key) ?? 0, color: s.color })).filter((row) => row.value > 0),
    uses.length,
  );
  byId("skill-dialog-loaders").innerHTML = Charts.barList(countRows(uses, (e) => e.agent ?? MAIN_CONVERSATION), uses.length);
  byId("skill-dialog-repos").innerHTML = Charts.barList(countRows(uses, (e) => repoLabel(e.repo)), uses.length);
  dialog.append(byId("tip"));
  dialog.showModal();
  renderColumns({ chartId: "skill-dialog-chart", items: uses, view: currentView, measure: (own) => own.length, noun: "loads", height: 180 });
}

function wireSkillDialog() {
  const dialog = byId("skill-dialog");
  byId("skills").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-skill]");
    if (button) openSkill(button.dataset.skill);
  });
  byId("skill-dialog-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    byId("tip").hidden = true;
    document.body.append(byId("tip"));
  });
}

function positionTip(tip, event) {
  const x = Math.min(event.clientX + TIP_OFFSET, window.innerWidth - tip.offsetWidth - TIP_MARGIN);
  const below = event.clientY + TIP_OFFSET;
  const y = below + tip.offsetHeight > window.innerHeight - TIP_MARGIN ? event.clientY - tip.offsetHeight - TIP_OFFSET : below;
  tip.style.left = `${Math.max(TIP_MARGIN, x)}px`;
  tip.style.top = `${y}px`;
}

function wireTooltip() {
  const tip = byId("tip");
  document.addEventListener("pointermove", (event) => {
    const target = event.target.closest?.("[data-tip]");
    if (!target) {
      tip.hidden = true;
      return;
    }
    tip.textContent = target.dataset.tip;
    tip.hidden = false;
    positionTip(tip, event);
  });
  document.addEventListener("pointerleave", () => (tip.hidden = true));
  window.addEventListener("scroll", () => (tip.hidden = true), { passive: true });
}

function wireSegmented(id, options, key, onChange = render) {
  initSegmented(byId(id), options, (value) => {
    state[key] = value;
    syncSegmented(byId(id), value);
    writeHash();
    onChange();
  });
  syncSegmented(byId(id), state[key]);
}

function wireControls() {
  wireSegmented("part-control", PARTS, "part", () => {
    render();
    window.scrollTo(0, 0);
  });
  wireSegmented("period-control", PERIODS, "period");
  wireSegmented("claude-metric-control", CLAUDE_METRICS, "claudeMetric");
  wireSegmented("code-metric-control", CODE_METRICS, "codeMetric");
  byId("skill-search").addEventListener("input", (event) => {
    state.skillQuery = event.target.value;
    renderSkillRanking(currentView);
  });
  byId("skills-toggle").addEventListener("click", () => {
    state.showAllSkills = !state.showAllSkills;
    renderSkillRanking(currentView);
  });
  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(render, RESIZE_DEBOUNCE_MS);
  });
}

loadData();
readHash();
wireControls();
wireRepoPicker();
wireThemeControl();
wireSkillDialog();
wireTooltip();
applyTheme(readStoredTheme());
renderRepoPicker();
renderFooter();
render();
