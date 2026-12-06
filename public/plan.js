// Goal plan — the daily calorie target worked backward from a goal weight and date.
// The server (/api/garmin/plan) does the maths from Garmin burn and recent weigh-ins;
// this file applies the result to the existing targets and explains it on the home screen.
// Uses globals from app.js: authHeaders, getStorage, setStorage, todayKey, esc,
// adjustMacrosForBurn, updateMacroTargetsRow, reportClientError.

function goalPlanActive() {
  const p = getStorage('goalPlan', null);
  return !!(p && p.active && p.date === todayKey());
}

function _planDate(d) {
  return new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function renderGoalPlanBanner() {
  const el = document.getElementById('goalPlanBanner');
  if (!el) return;
  const p = getStorage('goalPlan', null);
  if (!p || !p.active || p.date !== todayKey()) { el.style.display = 'none'; return; }
  const n = (v) => Number(v).toLocaleString();
  const lines = [];

  if (p.to_lose <= 0) {
    lines.push(`You are at or under ${p.goal_weight} lb — eating at maintenance, ${n(p.macros.calories)} a day.`);
  } else if (p.days_left <= 0) {
    lines.push(`The goal date has passed with ${p.to_lose} lb to go. Set a new date in Settings.`);
  } else {
    lines.push(`Now ${p.trend_weight} lb · ${p.to_lose} lb to go · ${p.days_left} days left`);
    lines.push(`You burn about ${n(p.base_burn)} a day before workouts. Eating ${n(p.macros.calories)} is a ${n(p.deficit)} deficit, about ${p.lbs_per_week} lb a week.`);
    if (p.on_track) {
      lines.push(`On pace for ${p.goal_weight} lb by ${_planDate(p.goal_date)}.`);
    } else {
      const when = p.projected_goal_date ? ` and ${p.goal_weight} lb around ${_planDate(p.projected_goal_date)}` : '';
      lines.push(`This is the fastest safe pace: about ${p.projected_weight} lb on ${_planDate(p.goal_date)}${when}. Hitting the date exactly would need a ${n(p.needed_deficit)} deficit.`);
    }
  }
  if (p.exercise_net_today > 0) lines.push(`Today's workout adds ${n(p.exercise_net_today)} → target ${n(p.target_today)}.`);
  if (p.weight_stale || p.weigh_ins < 3) lines.push('Weigh in a few mornings this week — the plan sharpens with each one.');
  if (!p.burn_from_garmin) lines.push('Using an estimated burn until Garmin has a few days of data.');

  el.innerHTML = `<div class="plan-head">🎯 ${esc(String(p.goal_weight))} lb by ${esc(_planDate(p.goal_date))}</div>`
    + lines.map(l => `<div class="plan-line">${esc(l)}</div>`).join('');
  el.style.display = 'block';
}

async function refreshGoalPlan() {
  let p;
  try {
    const res = await fetch('/api/garmin/plan?date=' + todayKey(), { headers: authHeaders() });
    p = await res.json();
    if (!res.ok || !p.ok) return;
  } catch (e) { return; }               // offline: keep whatever plan is stored
  setStorage('goalPlan', p);
  if (p.active) {
    setStorage('userMacros', p.macros);
    setStorage('userTDEE', p.base_burn);
    const goals = getStorage('userGoals', {});
    Object.assign(goals, { weight: p.trend_weight, goal: p.goal_weight, goalDate: p.goal_date });
    setStorage('userGoals', goals);
    try { localStorage.removeItem('adaptiveMacros'); } catch (_) {}
    try {
      adjustMacrosForBurn(p.exercise_net_today || 0);   // re-renders the rings from the new base
      updateMacroTargetsRow();
    } catch (e) { reportClientError('goal_plan_apply', e, {}); }
  }
  renderGoalPlanBanner();
}

// ── Garmin as the source of truth for activity ──────────────────────────
// Once Garmin is syncing, today's activity card, the shoe prompt and the daily
// burn history all come from Garmin (every activity type), not TrainingPeaks.
const GARMIN_RUN_TYPES = /run/;          // running, trail_running, treadmill_running, track_running…
const GARMIN_TYPE_WORDS = [[/run/, 'run'], [/cycling|biking|ride/, 'ride'], [/swim/, 'swim'], [/walk|hik/, 'walk'], [/strength|training|cardio|hiit/, 'workout']];

function garminIsSource() { return !!getStorage('garminSource', false); }

// Did Garmin record any activity on this date (YYYY-MM-DD)?
function garminWorkedOutOn(key) {
  return garminIsSource() && (getStorage('garminActiveDates', []) || []).includes(key);
}

function _garminTodayActs() {
  const g = getStorage('garminToday', null);
  return g && g.date === todayKey() ? (g.activities || []) : [];
}

// Today's running only — what shoe mileage is based on
function garminRunToday() {
  const runs = _garminTodayActs().filter(a => GARMIN_RUN_TYPES.test(a.type || ''));
  return {
    meters: runs.reduce((s, a) => s + (a.distance_m || 0), 0),
    seconds: runs.reduce((s, a) => s + (a.duration_s || 0), 0),
    calories: runs.reduce((s, a) => s + (a.calories || 0), 0),
    activityId: runs.length ? 'garmin-' + runs[0].activity_id : null,
    count: runs.length,
  };
}

function garminTodayTitle() {
  const acts = _garminTodayActs();
  if (!acts.length) return 'No activities today';
  const words = acts.map(a => (GARMIN_TYPE_WORDS.find(([re]) => re.test(a.type || '')) || [null, 'activity'])[1]);
  const same = words.every(w => w === words[0]);
  if (acts.length === 1) return `1 ${words[0]} today`;
  return same ? `${acts.length} ${words[0]}s today` : `${acts.length} activities today`;
}

async function refreshGarminToday() {
  let d;
  try {
    const res = await fetch('/api/garmin/today?date=' + todayKey(), { headers: authHeaders() });
    d = await res.json();
    if (!res.ok || !d.ok) return;
  } catch (e) { return; }               // offline: keep the stored state
  setStorage('garminSource', !!d.syncing);
  if (!d.syncing) return;

  const today = todayKey();
  const acts = (d.activities || []).filter(a => a.date === today);
  setStorage('garminToday', { date: today, activities: acts, fetched: Date.now() });
  setStorage('garminActiveDates', d.active_dates || []);   // any Garmin activity counts as a workout day

  // Net workout burn per day (gross minus the resting calories Garmin reports for
  // the same minutes) for the weekly balance and history. Garmin overwrites what
  // TrainingPeaks left for the days it covers.
  const burnLog = getStorage('burnLog', {});
  const netByDate = {};
  for (const a of d.activities || []) netByDate[a.date] = (netByDate[a.date] || 0) + Math.max(0, (a.calories || 0) - (a.bmr_calories || 0));
  for (const row of d.daily || []) {
    const net = Math.round(netByDate[row.date] || 0);
    if (net > 0) burnLog[row.date] = net; else delete burnLog[row.date];
  }
  setStorage('burnLog', burnLog);

  const sum = (k) => acts.reduce((s, a) => s + (a[k] || 0), 0);
  const run = garminRunToday();
  // tpToday is the app's "today's run" record (shoe card, shoe assignment)
  setStorage('tpToday', { calories: Math.round(run.calories), distance: run.meters, duration: run.seconds, fetched: Date.now(), source: 'garmin' });
  try {
    const card = document.getElementById('garminCard');
    if (card) card.style.display = 'block';
    renderGarminCard(Math.round(sum('calories')), sum('distance_m'), sum('duration_s'), acts.length);
    renderShoeSyncCard();
    renderWeeklyBalance();
    renderStreakCard();
    updateCheckinSummaryCard();
    // Ask which shoes once per run, unless today's run is already logged
    if (run.count > 0 && run.meters > 0 && !getShoeRuns().some(r => r.date === today)) {
      onRunSynced({ date: today, miles: run.meters / 1609.34, duration: run.seconds, calories: Math.round(run.calories), activityId: run.activityId });
    }
  } catch (e) { reportClientError('garmin_today_render', e, {}); }
  // TrainingPeaks still supplies planned workouts for the fueling banner
  if (getStorage('tpConnected', null) && typeof fetchTPPlanned === 'function') safeCall(fetchTPPlanned, 'fetchTPPlanned');
}

document.addEventListener('DOMContentLoaded', () => {
  renderGoalPlanBanner();
  // after sign-in and the first render settle
  setTimeout(() => { refreshGarminToday().then(refreshGoalPlan); }, 2000);
});
