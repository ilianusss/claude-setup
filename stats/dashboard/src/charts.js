"use strict";

const Charts = (() => {
  const AXIS_WIDTH = 36;
  const PLOT_RIGHT = 8;
  const PLOT_TOP = 12;
  const PLOT_BOTTOM = 26;
  const TARGET_TICKS = 4;
  const MAX_BAR_WIDTH = 28;
  const BAR_FILL = 0.72;
  const SEGMENT_GAP = 2;
  const BAR_RADIUS = 4;
  const X_LABEL_WIDTH = 44;
  const TICK_OFFSET = 6;
  const MARKER_RADIUS = 4;
  const SPARK_WIDTH = 120;
  const SPARK_HEIGHT = 32;
  const PERCENT_MAX = 100;
  const PERCENT_TICKS = [0, 25, 50, 75, 100];
  const WEEK_DAYS = 7;
  const DAY_MS = 24 * 3600 * 1000;

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  }

  function niceTicks(max, { integer }) {
    const rough = Math.max(max, integer ? 1 : Number.EPSILON) / TARGET_TICKS;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const candidate = [1, 2, 5, 10].map((m) => m * magnitude).find((step) => step >= rough);
    const step = integer ? Math.max(1, candidate) : candidate;
    const ticks = [];
    for (let tick = 0; tick < max + step; tick += step) ticks.push(Number(tick.toPrecision(12)));
    return ticks.length > 1 ? ticks : [0, step];
  }

  function topRoundedBar(x, y, width, height) {
    const r = Math.min(BAR_RADIUS, width / 2, height);
    return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
  }

  function frame(width, height) {
    return { left: AXIS_WIDTH, right: width - PLOT_RIGHT, top: PLOT_TOP, bottom: height - PLOT_BOTTOM, plotHeight: height - PLOT_TOP - PLOT_BOTTOM };
  }

  function yAxis(ticks, plot, y, format) {
    return ticks
      .map((tick) => `
        <line class="grid${tick === 0 ? " baseline" : ""}" x1="${plot.left}" x2="${plot.right}" y1="${y(tick)}" y2="${y(tick)}"/>
        <text class="tick" x="${plot.left - TICK_OFFSET}" y="${y(tick)}" text-anchor="end" dominant-baseline="middle">${format(tick)}</text>`)
      .join("");
  }

  function svg(width, height, label, body) {
    return `<svg class="chart-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(label)}">${body}</svg>`;
  }

  function stackSegments(bucket, series, x, barWidth, y, scale) {
    const present = series.filter((s) => (bucket.values.get(s.key) ?? 0) > 0);
    let bottom = y(0);
    return present
      .map((s, i) => {
        const top = bottom - bucket.values.get(s.key) * scale;
        const isTop = i === present.length - 1;
        const drawnTop = isTop ? top : top + SEGMENT_GAP;
        const drawnHeight = Math.max(bottom - drawnTop, 0.5);
        bottom = top;
        const path = isTop ? topRoundedBar(x, drawnTop, barWidth, drawnHeight) : `M${x},${drawnTop}h${barWidth}v${drawnHeight}h${-barWidth}Z`;
        return `<path d="${path}" fill="${s.color}"/>`;
      })
      .join("");
  }

  function columnChart({ buckets, series, width, height = 240, label, labelOf, describe, formatTick = (t) => t.toLocaleString("en-GB") }) {
    const plot = frame(width, height);
    const ticks = niceTicks(Math.max(...buckets.map((b) => b.total), 0), { integer: true });
    const top = ticks[ticks.length - 1];
    const scale = plot.plotHeight / top;
    const y = (value) => plot.bottom - value * scale;
    const slot = (plot.right - plot.left) / buckets.length;
    const barWidth = Math.max(1, Math.min(MAX_BAR_WIDTH, slot * BAR_FILL));
    const labelEvery = Math.ceil(X_LABEL_WIDTH / slot);

    const columns = buckets
      .map((bucket, i) => {
        const x = plot.left + i * slot + (slot - barWidth) / 2;
        const xLabel = i % labelEvery === 0
          ? `<text class="tick" x="${x + barWidth / 2}" y="${height - 8}" text-anchor="middle">${escapeHtml(labelOf(bucket))}</text>`
          : "";
        return `
          <g class="column" data-tip="${escapeHtml(describe(bucket))}">
            <rect class="hit" x="${plot.left + i * slot}" y="${plot.top}" width="${slot}" height="${plot.plotHeight}"/>
            ${stackSegments(bucket, series, x, barWidth, y, scale)}
            ${xLabel}
          </g>`;
      })
      .join("");
    return svg(width, height, label, yAxis(ticks, plot, y, formatTick) + columns);
  }

  function lineChart({ series, width, height = 240, label, xLabelOf, formatValue, describe }) {
    const plot = frame(width, height);
    const points = series[0].values.length;
    const ticks = niceTicks(Math.max(...series.flatMap((s) => s.values), 0), { integer: false });
    const top = ticks[ticks.length - 1];
    const step = (plot.right - plot.left) / (points - 1);
    const x = (i) => plot.left + i * step;
    const y = (value) => plot.bottom - (value / top) * plot.plotHeight;

    const lines = series
      .map((s) => `<path class="line" d="${s.values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(v)}`).join("")}" stroke="${s.color}"/>`)
      .join("");
    const hovers = series[0].values
      .map((_, i) => `
        <g class="hover-col" data-tip="${escapeHtml(describe(i))}">
          <rect class="hit" x="${x(i) - step / 2}" y="${plot.top}" width="${step}" height="${plot.plotHeight}"/>
          <line class="crosshair" x1="${x(i)}" x2="${x(i)}" y1="${plot.top}" y2="${plot.bottom}"/>
          ${series.map((s) => `<circle class="marker" cx="${x(i)}" cy="${y(s.values[i])}" r="${MARKER_RADIUS}" fill="${s.color}"/>`).join("")}
          ${xLabelOf(i) ? `<text class="tick" x="${x(i)}" y="${height - 8}" text-anchor="middle">${escapeHtml(xLabelOf(i))}</text>` : ""}
        </g>`)
      .join("");
    return svg(width, height, label, yAxis(ticks, plot, y, formatValue) + lines + hovers);
  }

  function windowChart({ window, now, width, height = 180, color, label, labelOfDay, describe }) {
    const plot = frame(width, height);
    const span = window.end - window.start;
    const x = (date) => plot.left + ((date - window.start) / span) * (plot.right - plot.left);
    const y = (value) => plot.bottom - (Math.min(value, PERCENT_MAX) / PERCENT_MAX) * plot.plotHeight;
    const dayWidth = (plot.right - plot.left) / WEEK_DAYS;
    const labelEvery = Math.ceil(X_LABEL_WIDTH / dayWidth);

    const days = Array.from({ length: WEEK_DAYS + 1 }, (_, i) => new Date(window.start.getTime() + i * DAY_MS))
      .map((day, i) => (i % labelEvery === 0 ? `<text class="tick" x="${x(day)}" y="${height - 8}" text-anchor="middle">${escapeHtml(labelOfDay(day))}</text>` : ""))
      .join("");
    const pace = `<line class="pace" x1="${x(window.start)}" y1="${y(0)}" x2="${x(window.end)}" y2="${y(PERCENT_MAX)}"/>`;
    const nowLine = now > window.start && now < window.end ? `<line class="now" x1="${x(now)}" x2="${x(now)}" y1="${plot.top}" y2="${plot.bottom}"/>` : "";
    const steps = window.points.map((p, i) => (i === 0 ? `M${x(p.date)},${y(p.used)}` : `H${x(p.date)}V${y(p.used)}`)).join("");
    const points = window.points
      .map((p) => `<g class="point" data-tip="${escapeHtml(describe(p))}"><circle cx="${x(p.date)}" cy="${y(p.used)}" r="${MARKER_RADIUS}" fill="${color}"/></g>`)
      .join("");
    const body = yAxis(PERCENT_TICKS, plot, y, (tick) => `${tick} %`) + days + pace + nowLine + `<path class="line" d="${steps}" stroke="${color}"/>` + points;
    return svg(width, height, label, body);
  }

  function gappedPath(values, x, y) {
    return values.map((v, i) => (v === null ? "" : `${i === 0 || values[i - 1] === null ? "M" : "L"}${x(i)},${y(v)}`)).join("");
  }

  function weekCurveChart({ series, hours, width, height = 220, label, labelOfHour, describe }) {
    const plot = frame(width, height);
    const step = (plot.right - plot.left) / hours;
    const x = (hour) => plot.left + hour * step;
    const y = (value) => plot.bottom - (Math.min(value, PERCENT_MAX) / PERCENT_MAX) * plot.plotHeight;
    const pace = `<line class="pace" x1="${x(0)}" y1="${y(0)}" x2="${x(hours)}" y2="${y(PERCENT_MAX)}"/>`;
    const lines = series.map((s) => `<path class="line" d="${gappedPath(s.values, x, y)}" stroke="${s.color}"/>`).join("");
    const hovers = Array.from({ length: hours + 1 }, (_, hour) => `
        <g class="hover-col" data-tip="${escapeHtml(describe(hour))}">
          <rect class="hit" x="${x(hour) - step / 2}" y="${plot.top}" width="${step}" height="${plot.plotHeight}"/>
          <line class="crosshair" x1="${x(hour)}" x2="${x(hour)}" y1="${plot.top}" y2="${plot.bottom}"/>
          ${series.filter((s) => s.values[hour] !== null).map((s) => `<circle class="marker" cx="${x(hour)}" cy="${y(s.values[hour])}" r="${MARKER_RADIUS}" fill="${s.color}"/>`).join("")}
          ${labelOfHour(hour) ? `<text class="tick" x="${x(hour)}" y="${height - 8}" text-anchor="middle">${escapeHtml(labelOfHour(hour))}</text>` : ""}
        </g>`).join("");
    return svg(width, height, label, yAxis(PERCENT_TICKS, plot, y, (tick) => `${tick} %`) + pace + lines + hovers);
  }

  function sparkline(values) {
    const max = Math.max(...values, 0);
    if (values.length < 2 || max === 0) return `<svg class="sparkline" viewBox="0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}" aria-hidden="true"></svg>`;
    const x = (i) => (i / (values.length - 1)) * SPARK_WIDTH;
    const y = (v) => SPARK_HEIGHT - 2 - (v / max) * (SPARK_HEIGHT - 4);
    const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(v)}`).join("");
    return `
      <svg class="sparkline" viewBox="0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}" preserveAspectRatio="none" aria-hidden="true">
        <path class="spark-area" d="${line}L${SPARK_WIDTH},${SPARK_HEIGHT}L0,${SPARK_HEIGHT}Z"/>
        <path class="spark-line" d="${line}"/>
      </svg>`;
  }

  function seqStep(count, max, steps) {
    return count === 0 ? 0 : Math.max(1, Math.ceil((count / max) * steps));
  }

  function heatmap({ cells, dayNames, steps, label, describe }) {
    const max = Math.max(...cells.flat(), 0);
    const step = (count) => (count === 0 ? "var(--empty)" : `var(--seq-${seqStep(count, max, steps)})`);
    const hours = cells[0].map((_, hour) => `<span class="heat-axis">${hour % 3 === 0 ? `${hour}h` : ""}</span>`).join("");
    const rows = cells
      .map((row, weekday) => `
        <span class="heat-axis heat-day">${dayNames[weekday]}</span>
        ${row.map((count, hour) => `<span class="heat-cell" style="background:${step(count)}" data-tip="${escapeHtml(describe(weekday, hour, count))}"></span>`).join("")}`)
      .join("");
    const scale = Array.from({ length: steps }, (_, i) => `<span class="heat-cell" style="background:var(--seq-${i + 1})"></span>`).join("");
    return `
      <div class="heatmap" role="img" aria-label="${escapeHtml(label)}"><span></span>${hours}${rows}</div>
      <div class="heat-scale"><span>Quiet</span>${scale}<span>Peak (${max})</span></div>`;
  }

  function stackedBar(parts, max) {
    return `<span class="stacked">${parts
      .filter((p) => p.value > 0)
      .map((p) => `<span class="stacked-part" style="width:${(p.value / max) * 100}%;background:${p.color}"></span>`)
      .join("")}</span>`;
  }

  function barList(rows, total, format = (value) => value.toLocaleString("en-GB")) {
    if (rows.length === 0) return `<p class="muted">Nothing in this period.</p>`;
    const max = Math.max(...rows.map((r) => r.value));
    const share = (row) => (total > 0 ? Math.round((row.value / total) * 100) : 0);
    return `<ul class="bar-list">${rows
      .map((row) => `
        <li class="bar-row" data-tip="${escapeHtml(row.tip ?? `${row.label}: ${format(row.value)} (${share(row)} %)`)}">
          <span class="bar-label">${row.color ? `<span class="swatch" style="background:${row.color}"></span>` : ""}${escapeHtml(row.label)}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${max > 0 ? (row.value / max) * 100 : 0}%;background:${row.color ?? "var(--accent)"}"></span></span>
          <span class="bar-value">${escapeHtml(format(row.value))}</span>
          <span class="bar-share">${share(row)} %</span>
        </li>`)
      .join("")}</ul>`;
  }

  function dataTable(headers, rows) {
    return `
      <div class="table-scroll"><table class="data-table">
        <thead><tr>${headers.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>`;
  }

  return { escapeHtml, columnChart, lineChart, windowChart, weekCurveChart, sparkline, heatmap, stackedBar, barList, dataTable };
})();
