// Home weight card and usage-driven visibility.
// The weight card reads every weigh-in (Garmin scale and manual) from the server,
// so it no longer depends on the manual log alone. Cards that only make sense
// while food is being logged step aside when it isn't.
// Uses globals from app.js: authHeaders, getStorage, todayKey, esc, openWeightModal, logInteraction.

const WEIGHT_TREND_DAYS = 7;          // weigh-ins inside this window make up the trend
const WEIGHT_CHART_DAYS = 90;
const WEIGHT_STALE_DAYS = 4;          // nudge after this many days without a weigh-in
const FOOD_QUIET_DAYS = 7;            // no food logged for this long hides food-only cards

const _wDays = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000);
const _wShift = (date, n) => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const _wDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const _wSigned = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(1);

// Mean of the weigh-ins in the 7 days ending on `end`; null when there are none
function _weightTrendAt(points, end) {
  const from = _wShift(end, -(WEIGHT_TREND_DAYS - 1));
  const win = points.filter(p => p.date >= from && p.date <= end);
  return win.length ? { value: win.reduce((s, p) => s + p.weight, 0) / win.length, n: win.length } : null;
}

function _weightChart(points, goal, today) {
  const start = _wShift(today, -(WEIGHT_CHART_DAYS - 1));
  const pts = points.filter(p => p.date >= start);
  if (pts.length < 2) return '';
  const W = 320, H = 96, padX = 4, padTop = 8, padBottom = 14;
  // Rolling 7-day mean at each weigh-in: the line to read; the dots are single readings
  const trend = pts.map(p => ({ date: p.date, v: _weightTrendAt(points, p.date).value }));
  const all = [...pts.map(p => p.weight), ...trend.map(t => t.v), ...(goal ? [goal] : [])];
  const lo = Math.min(...all) - 0.8, hi = Math.max(...all) + 0.8;
  const x = (date) => padX + (_wDays(start, date) / (WEIGHT_CHART_DAYS - 1)) * (W - 2 * padX);
  const y = (v) => padTop + (1 - (v - lo) / (hi - lo)) * (H - padTop - padBottom);
  const line = trend.map((t, i) => `${i ? 'L' : 'M'}${x(t.date).toFixed(1)},${y(t.v).toFixed(1)}`).join(' ');
  const last = trend[trend.length - 1];
  return `<svg class="wt-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight over the last ${WEIGHT_CHART_DAYS} days: single weigh-ins as dots, 7-day average as a line${goal ? ', goal as a dashed line' : ''}">
    ${goal ? `<line x1="${padX}" x2="${W - padX}" y1="${y(goal).toFixed(1)}" y2="${y(goal).toFixed(1)}" class="wt-goal"/><text x="${W - padX}" y="${(y(goal) - 3).toFixed(1)}" text-anchor="end" class="wt-label">goal ${goal}</text>` : ''}
    ${pts.map(p => `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p.weight).toFixed(1)}" r="1.8" class="wt-dot"/>`).join('')}
    <path d="${line}" class="wt-line"/>
    <circle cx="${x(last.date).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="3.4" class="wt-now"/>
    <text x="${padX}" y="${H - 2}" class="wt-label">${esc(_wDate(start))}</text>
    <text x="${W - padX}" y="${H - 2}" text-anchor="end" class="wt-label">today</text>
  </svg>`;
}

function _weightCardHtml(d) {
  const today = d.date, points = d.points || [], plan = d.plan && d.plan.active ? d.plan : null;
  const head = `<div class="wt-head"><div class="body-title">⚖️ Weight</div><button class="body-link" style="padding:0" onclick="openWeightModal()">+ Log manually</button></div>`;
  if (!points.length) {
    return head + `<div class="body-sub">No weigh-ins in the last 120 days. Step on your Garmin scale and it will appear here, or log one by hand.</div>`;
  }
  const latest = points[points.length - 1];
  const now = _weightTrendAt(points, latest.date);
  // A month back, weigh-ins can be sparse: take the nearest week that has any
  const monthAgo = [30, 27, 33, 24, 36].map(n => _weightTrendAt(points, _wShift(latest.date, -n))).find(Boolean) || null;
  const weekAgo = _weightTrendAt(points, _wShift(latest.date, -7));
  const goal = plan ? plan.goal_weight : (getStorage('userGoals', {}).goal || null);
  const sinceLast = _wDays(latest.date, today);

  const stat = (label, value, sub) => `<div class="wt-stat"><div class="wt-stat-label">${label}</div><div class="wt-stat-val">${value}</div>${sub ? `<div class="wt-stat-sub">${sub}</div>` : ''}</div>`;
  const stats = [
    stat('7-day average', `${now.value.toFixed(1)}<span> lb</span>`, `${now.n} weigh-in${now.n === 1 ? '' : 's'}`),
    stat('Last weigh-in', `${latest.weight.toFixed(1)}<span> lb</span>`, sinceLast === 0 ? 'today' : sinceLast === 1 ? 'yesterday' : `${esc(_wDate(latest.date))}`),
    goal ? stat('To goal', now.value > goal ? `${(now.value - goal).toFixed(1)}<span> lb</span>` : 'Reached', `goal ${goal} lb`) : '',
  ].join('');

  const lines = [];
  const changes = [
    weekAgo ? `<b>${_wSigned(now.value - weekAgo.value)} lb</b> vs a week ago` : null,
    monthAgo ? `<b>${_wSigned(now.value - monthAgo.value)} lb</b> vs 30 days ago` : null,
  ].filter(Boolean);
  if (changes.length) lines.push(changes.join(' · '));
  if (latest.body_fat != null) lines.push(`Scale body fat <b>${latest.body_fat}%</b>${latest.muscle ? ` · muscle <b>${latest.muscle.toFixed(1)} lb</b>` : ''}`);
  if (plan && plan.to_lose > 0 && plan.days_left > 0) {
    lines.push(plan.on_track
      ? `On pace for ${plan.goal_weight} lb by ${esc(_wDate(plan.goal_date))}.`
      : `At the current plan: about <b>${plan.projected_weight} lb</b> on ${esc(_wDate(plan.goal_date))}${plan.projected_goal_date ? `, ${plan.goal_weight} lb around ${esc(_wDate(plan.projected_goal_date))}` : ''}.`);
  }
  const nudge = sinceLast >= WEIGHT_STALE_DAYS
    ? `<div class="wt-nudge">No weigh-in for ${sinceLast} days. The trend and your calorie plan are running on old numbers; step on the scale tomorrow morning.</div>` : '';

  return head + `<div class="wt-stats">${stats}</div>${_weightChart(points, goal, today)}`
    + lines.map(l => `<div class="wt-line-text">${l}</div>`).join('') + nudge
    + `<div class="body-sub" style="margin-top:8px">Single readings swing a few pounds with water and food, so the line shows the 7-day average.</div>`;
}

async function renderWeightHomeCard() {
  const el = document.getElementById('weightHomeCard');
  if (!el) return;
  const cached = getStorage('weightHomeCache', null);
  if (cached && cached.date === todayKey()) el.innerHTML = _weightCardHtml(cached);
  else if (!el.innerHTML) el.innerHTML = '<div class="body-title">⚖️ Weight</div><div class="body-sub">Loading…</div>';
  try {
    const res = await fetch('/api/garmin/weight?date=' + todayKey() + '&days=120', { headers: authHeaders() });
    const d = await res.json();
    if (!res.ok || !d.ok) return;
    setStorage('weightHomeCache', d);
    el.innerHTML = _weightCardHtml(d);
  } catch (_) { /* offline: the cached card stays */ }
}

// ── Cards that only matter while food is being logged ───────────────────
function foodLoggedRecently() {
  const entries = getStorage('foodEntries', {});
  const today = todayKey();
  for (let i = 0; i < FOOD_QUIET_DAYS; i++) {
    const day = entries[_wShift(today, -i)];
    if (Array.isArray(day) && day.length) return true;
  }
  return false;
}

function applyFoodCardVisibility() {
  document.body.classList.toggle('no-recent-food', !foodLoggedRecently());
}

document.addEventListener('DOMContentLoaded', () => {
  applyFoodCardVisibility();
  try { logInteraction('app_open', ''); } catch (_) {}
  setTimeout(renderWeightHomeCard, 1800);   // after sign-in settles
});
