// Training analysis: turns the stored Garmin activities, daily summaries and
// wellness rows into the numbers a running coach and a cycling coach work from.
// The AI coach receives this JSON; nothing here calls Garmin or the model.

const M_PER_MI = 1609.344;
const FT_PER_M = 3.28084;
const RUN_RE = /run/;
const RIDE_RE = /cycling|biking|ride/;
const BEST_SPLITS = [["1k", "fastestSplit_1000", 1000], ["mile", "fastestSplit_1609", 1609.344], ["5k", "fastestSplit_5000", 5000],
  ["10k", "fastestSplit_10000", 10000], ["half_marathon", "fastestSplit_21098", 21097.5], ["marathon", "fastestSplit_42195", 42195]];
const POWER_CURVE = [["5s", "maxAvgPower_5"], ["1min", "maxAvgPower_60"], ["5min", "maxAvgPower_300"], ["20min", "maxAvgPower_1200"], ["60min", "maxAvgPower_3600"]];

const addDays = (date, n) => new Date(new Date(date + "T12:00:00Z").getTime() + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((new Date(b + "T12:00:00Z") - new Date(a + "T12:00:00Z")) / 86400000);
const r1 = (v) => v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
const r2 = (v) => v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100;
const r0 = (v) => v == null || !Number.isFinite(v) ? null : Math.round(v);
const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
const vals = (arr, f) => arr.map(f).filter(v => v != null && Number.isFinite(v));
const mean = (arr, f) => { const v = vals(arr, f); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
// Duration-weighted mean, so a 20-minute shake-out doesn't count as much as a long run
const wmean = (arr, f) => {
  let num = 0, den = 0;
  for (const x of arr) { const v = f(x), w = x.duration_s || 0; if (v != null && Number.isFinite(v) && w > 0) { num += v * w; den += w; } }
  return den ? num / den : null;
};

function clock(sec) {
  if (sec == null || !Number.isFinite(sec)) return null;
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
// metres per second → "m:ss" per mile
const pace = (mps) => mps && mps > 0 ? clock(M_PER_MI / mps) : null;
const mondayOf = (date) => { const d = new Date(date + "T12:00:00Z"); return addDays(date, -((d.getUTCDay() + 6) % 7)); };

function parseActivity(row) {
  let d = {};
  try { d = row.detail_json ? JSON.parse(row.detail_json) : {}; } catch (_) {}
  return { ...row, d };
}

function hrZoneSeconds(a) {
  return [1, 2, 3, 4, 5].map(z => a.d[`hrTimeInZone_${z}`] || 0);
}

// Share of heart-rate time in easy (Z1-2), moderate (Z3) and hard (Z4-5) work
function intensitySplit(acts) {
  const z = [0, 0, 0, 0, 0];
  for (const a of acts) hrZoneSeconds(a).forEach((s, i) => { z[i] += s; });
  const total = z.reduce((s, x) => s + x, 0);
  if (!total) return null;
  const pct = (x) => Math.round(x / total * 100);
  return { easy_z1_z2_pct: pct(z[0] + z[1]), moderate_z3_pct: pct(z[2]), hard_z4_z5_pct: pct(z[3] + z[4]), zone_pct: z.map(pct) };
}

function runSummary(runs, weeks) {
  if (!runs.length) return { runs: 0 };
  const speed = (a) => a.d.avgGradeAdjustedSpeed || a.d.averageSpeed || (a.distance_m && a.duration_s ? a.distance_m / a.duration_s : null);
  const gaSpeed = wmean(runs, speed);
  const hr = wmean(runs, a => a.avg_hr);
  const power = wmean(runs, a => a.d.avgPower);
  return {
    runs: runs.length,
    miles: r1(sum(runs, a => a.distance_m) / M_PER_MI),
    miles_per_week: r1(sum(runs, a => a.distance_m) / M_PER_MI / weeks),
    hours: r1(sum(runs, a => a.duration_s) / 3600),
    runs_per_week: r1(runs.length / weeks),
    longest_run_mi: r1(Math.max(...runs.map(a => a.distance_m || 0)) / M_PER_MI),
    elevation_gain_ft: r0(sum(runs, a => a.elevation_gain_m) * FT_PER_M),
    avg_pace_per_mi: pace(wmean(runs, a => a.d.averageSpeed)),
    grade_adjusted_pace_per_mi: pace(gaSpeed),
    avg_hr: r0(hr),
    // Efficiency factor: grade-adjusted metres per minute for each heartbeat per minute. Higher = fitter.
    efficiency_factor: gaSpeed && hr ? r2(gaSpeed * 60 / hr) : null,
    avg_power_w: r0(power),
    // Running effectiveness: speed bought per watt
    speed_per_watt: gaSpeed && power ? r2(gaSpeed * 1000 / power) : null,
    cadence_spm: r0(wmean(runs, a => a.d.averageRunningCadenceInStepsPerMinute)),
    stride_length_m: r2(wmean(runs, a => a.d.avgStrideLength) / 100),
    ground_contact_ms: r0(wmean(runs, a => a.d.avgGroundContactTime)),
    vertical_oscillation_cm: r1(wmean(runs, a => a.d.avgVerticalOscillation)),
    vertical_ratio_pct: r1(wmean(runs, a => a.d.avgVerticalRatio)),
    avg_temp_c: r0(mean(runs, a => a.d.maxTemperature != null && a.d.minTemperature != null ? (a.d.maxTemperature + a.d.minTemperature) / 2 : null)),
    training_load_per_week: r0(sum(runs, a => a.training_load) / weeks),
    avg_aerobic_training_effect: r1(mean(runs, a => a.aerobic_te)),
    intensity: intensitySplit(runs),
  };
}

function bestEfforts(runs) {
  const out = {};
  for (const [label, key] of BEST_SPLITS) {
    let best = null;
    for (const a of runs) { const t = a.d[key]; if (t && (!best || t < best.t)) best = { t, date: a.date }; }
    if (best) out[label] = { time: clock(best.t), seconds: Math.round(best.t), date: best.date };
  }
  return out;
}

// Riegel: T2 = T1 × (D2 / D1)^1.06
function racePredictions(best) {
  const base = best["10k"] ? ["10k", 10000] : best["5k"] ? ["5k", 5000] : null;
  if (!base) return null;
  const t1 = best[base[0]].seconds, d1 = base[1];
  const pred = (d) => clock(t1 * Math.pow(d / d1, 1.06));
  return { from: `${base[0]} best of ${best[base[0]].time} on ${best[base[0]].date}`, method: "Riegel, exponent 1.06",
    "5k": pred(5000), "10k": pred(10000), half_marathon: pred(21097.5), marathon: pred(42195) };
}

// Daily training load for a window ending on `end` (zero for rest days)
function dailyLoads(acts, end, days) {
  const by = {};
  for (const a of acts) by[a.date] = (by[a.date] || 0) + (a.training_load || 0);
  return Array.from({ length: days }, (_, i) => by[addDays(end, -(days - 1 - i))] || 0);
}

function loadMetrics(acts, end) {
  const last7 = dailyLoads(acts, end, 7), last28 = dailyLoads(acts, end, 28), prev7 = dailyLoads(acts, addDays(end, -7), 7);
  const s7 = last7.reduce((s, x) => s + x, 0), s28 = last28.reduce((s, x) => s + x, 0), p7 = prev7.reduce((s, x) => s + x, 0);
  const m7 = s7 / 7, sd7 = Math.sqrt(last7.reduce((s, x) => s + (x - m7) ** 2, 0) / 7);
  const monotony = sd7 > 0 ? m7 / sd7 : null;
  return {
    acute_load_last_7d: r0(s7),
    chronic_load_weekly_avg_28d: r0(s28 / 4),
    // Acute:chronic workload ratio. 0.8-1.3 is the usual "safe build" band; above 1.5 raises injury risk.
    acute_chronic_ratio: s28 > 0 ? r2(s7 / (s28 / 4)) : null,
    week_over_week_change_pct: p7 > 0 ? r0((s7 - p7) / p7 * 100) : null,
    // Foster monotony (mean daily load / SD) and strain (weekly load × monotony). Monotony above 2 = too little variation.
    monotony: r2(monotony),
    strain: monotony ? r0(s7 * monotony) : null,
  };
}

function weeklyTable(acts, start, end) {
  const weeks = [];
  for (let w = mondayOf(start); w <= end; w = addDays(w, 7)) {
    const inWeek = acts.filter(a => a.date >= w && a.date <= addDays(w, 6));
    const runs = inWeek.filter(a => RUN_RE.test(a.type || "")), rides = inWeek.filter(a => RIDE_RE.test(a.type || ""));
    const gaSpeed = wmean(runs, a => a.d.avgGradeAdjustedSpeed || a.d.averageSpeed), hr = wmean(runs, a => a.avg_hr);
    weeks.push({
      week_of: w,
      runs: runs.length,
      run_miles: r1(sum(runs, a => a.distance_m) / M_PER_MI),
      long_run_mi: runs.length ? r1(Math.max(...runs.map(a => a.distance_m || 0)) / M_PER_MI) : 0,
      run_pace: pace(wmean(runs, a => a.d.averageSpeed)),
      run_avg_hr: r0(hr),
      efficiency_factor: gaSpeed && hr ? r2(gaSpeed * 60 / hr) : null,
      rides: rides.length,
      ride_miles: r1(sum(rides, a => a.distance_m) / M_PER_MI),
      hours_all: r1(sum(inWeek, a => a.duration_s) / 3600),
      load_all: r0(sum(inWeek, a => a.training_load)),
    });
  }
  return weeks;
}

function consistency(runs, start, end) {
  const dates = [...new Set(runs.map(a => a.date))].sort();
  let gap = 0, gapFrom = null;
  const marks = [start, ...dates, end];
  for (let i = 1; i < marks.length; i++) {
    const g = daysBetween(marks[i - 1], marks[i]) - (i === marks.length - 1 ? 0 : 1);
    if (g > gap) { gap = g; gapFrom = marks[i - 1]; }
  }
  return { run_days: dates.length, longest_gap_days: gap, longest_gap_after: gapFrom, days_since_last_run: dates.length ? daysBetween(dates[dates.length - 1], end) : null };
}

function cyclingSection(rides, weightKg) {
  if (!rides.length) return { rides: 0, note: "No rides recorded in this window." };
  const curve = {};
  for (const [label, key] of POWER_CURVE) {
    let best = null;
    for (const a of rides) { const p = a.d[key]; if (p && (!best || p > best.p)) best = { p, date: a.date }; }
    if (best) curve[label] = { watts: r0(best.p), w_per_kg: weightKg ? r2(best.p / weightKg) : null, date: best.date };
  }
  const best20 = Math.max(0, ...rides.map(a => a.d.max20MinPower || a.d.maxAvgPower_1200 || 0));
  const powerZones = (a) => {
    const z = [1, 2, 3, 4, 5, 6, 7].map(i => a.d[`powerTimeInZone_${i}`] || 0), t = z.reduce((s, x) => s + x, 0);
    return t ? z.map(x => Math.round(x / t * 100)) : null;
  };
  return {
    rides: rides.length,
    miles: r1(sum(rides, a => a.distance_m) / M_PER_MI),
    hours: r1(sum(rides, a => a.duration_s) / 3600),
    elevation_gain_ft: r0(sum(rides, a => a.elevation_gain_m) * FT_PER_M),
    best_power_curve: curve,
    // Functional threshold power estimate: 95% of the best 20-minute power in the window
    estimated_ftp_w: best20 ? r0(best20 * 0.95) : null,
    estimated_ftp_w_per_kg: best20 && weightKg ? r2(best20 * 0.95 / weightKg) : null,
    ftp_note: best20 ? "Estimated from the best 20 minutes inside a normal ride, not a dedicated test, so it is likely low." : null,
    ride_list: rides.slice(-12).map(a => ({
      date: a.date, name: a.name, miles: r1(a.distance_m / M_PER_MI), duration: clock(a.duration_s),
      avg_mph: r1((a.d.averageSpeed || 0) * 2.23694), elevation_gain_ft: r0((a.elevation_gain_m || 0) * FT_PER_M),
      avg_power_w: r0(a.d.avgPower), normalized_power_w: r0(a.d.normPower),
      // Variability index (NP / average power): 1.00-1.05 is steady, above 1.15 is surgy
      variability_index: a.d.normPower && a.d.avgPower ? r2(a.d.normPower / a.d.avgPower) : null,
      intensity_factor: r2(a.d.intensityFactor), tss: r0(a.d.trainingStressScore),
      avg_hr: r0(a.avg_hr), efficiency_factor_np_per_bpm: a.d.normPower && a.avg_hr ? r2(a.d.normPower / a.avg_hr) : null,
      cadence_rpm: r0(a.d.averageBikingCadenceInRevPerMinute), left_balance_pct: r1(a.d.avgLeftBalance),
      power_zone_pct_z1_to_z7: powerZones(a), garmin_load: r0(a.training_load), aerobic_te: r1(a.aerobic_te),
      effect: a.d.trainingEffectLabel || null, temp_c: a.d.maxTemperature ?? null,
    })),
  };
}

function recoveryBlock(rows) {
  return {
    days: rows.length,
    hrv_ms: r0(mean(rows, r => r.hrv_ms)),
    resting_hr: r0(mean(rows, r => r.resting_hr_bpm)),
    sleep_hours: r1(mean(rows, r => r.sleep_total_hrs)),
    sleep_score: r0(mean(rows, r => r.sleep_score)),
    stress: r0(mean(rows, r => r.stress_avg)),
    body_battery_peak: r0(mean(rows, r => r.body_battery_high)),
  };
}

export async function buildTrainingAnalysis(env, user, end, days) {
  const start = addDays(end, -(days - 1));
  const [actRows, wellRows, dailyRows] = await Promise.all([
    env.DB.prepare("SELECT * FROM garmin_activity WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY start_local").bind(user.id, start, end).all(),
    env.DB.prepare("SELECT date, weight_lbs, body_fat_pct, muscle_mass_lbs, hrv_ms, resting_hr_bpm, sleep_total_hrs, sleep_score, stress_avg, body_battery_high FROM wellness WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date").bind(user.id, start, end).all(),
    env.DB.prepare("SELECT date, steps, active_kcal, total_kcal, vo2_max, hrv_status FROM garmin_daily WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date").bind(user.id, start, end).all(),
  ]);
  const acts = (actRows.results || []).map(parseActivity);
  const wellness = wellRows.results || [], daily = dailyRows.results || [];
  const runs = acts.filter(a => RUN_RE.test(a.type || "")), rides = acts.filter(a => RIDE_RE.test(a.type || ""));
  const other = acts.filter(a => !RUN_RE.test(a.type || "") && !RIDE_RE.test(a.type || ""));

  const weights = wellness.filter(r => r.weight_lbs != null);
  const lastWeight = weights.length ? weights[weights.length - 1].weight_lbs : user.current_weight;
  const weightKg = lastWeight ? lastWeight / 2.2046226 : null;

  // Three equal blocks, oldest first, so trends read left to right
  const blockLen = Math.round(days / 3);
  const blocks = [0, 1, 2].map(i => {
    const bStart = addDays(start, i * blockLen), bEnd = i === 2 ? end : addDays(start, (i + 1) * blockLen - 1);
    const inBlock = (x) => x.date >= bStart && x.date <= bEnd;
    const span = (daysBetween(bStart, bEnd) + 1) / 7;
    return {
      from: bStart, to: bEnd,
      running: runSummary(runs.filter(inBlock), span),
      best_efforts: bestEfforts(runs.filter(inBlock)),
      recovery: recoveryBlock(wellness.filter(inBlock)),
      vo2_max: r1(mean(daily.filter(inBlock), r => r.vo2_max)),
      avg_daily_steps: r0(mean(daily.filter(inBlock), r => r.steps > 0 ? r.steps : null)),
    };
  });

  const best = bestEfforts(runs);
  const vo2 = daily.filter(r => r.vo2_max != null);
  const labels = {};
  for (const a of runs) if (a.d.trainingEffectLabel) labels[a.d.trainingEffectLabel] = (labels[a.d.trainingEffectLabel] || 0) + 1;

  return {
    ok: true,
    window: { from: start, to: end, days, source: "Garmin Connect" },
    athlete: { age: user.age || null, sex: user.gender || null, weight_lbs: r1(lastWeight), goal_weight_lbs: user.goal_weight || null },
    how_to_read: {
      efficiency_factor: "grade-adjusted metres per minute divided by average heart rate; rising at the same effort means better aerobic fitness",
      intensity: "share of heart-rate time: easy = zones 1-2, moderate = zone 3, hard = zones 4-5; endurance plans usually target about 80% easy",
      acute_chronic_ratio: "this week's load against the 4-week weekly average; 0.8-1.3 is the usual safe band",
      training_load: "Garmin's load score (EPOC-based) per activity",
      blocks: `three consecutive blocks of about ${blockLen} days, oldest first`,
    },
    running: {
      overall: runSummary(runs, days / 7),
      blocks_oldest_to_newest: blocks.map(b => ({ from: b.from, to: b.to, ...b.running, best_efforts: b.best_efforts })),
      best_efforts_in_window: best,
      race_predictions: racePredictions(best),
      training_effect_mix: labels,
      consistency: consistency(runs, start, end),
      longest_runs: [...runs].sort((a, b) => (b.distance_m || 0) - (a.distance_m || 0)).slice(0, 5).map(a => ({
        date: a.date, miles: r1(a.distance_m / M_PER_MI), time: clock(a.duration_s), pace: pace(a.d.averageSpeed), avg_hr: r0(a.avg_hr), name: a.name })),
      recent_runs: runs.slice(-14).map(a => ({
        date: a.date, name: a.name, miles: r1(a.distance_m / M_PER_MI), time: clock(a.duration_s), pace: pace(a.d.averageSpeed), avg_hr: r0(a.avg_hr), max_hr: r0(a.max_hr),
        cadence: r0(a.d.averageRunningCadenceInStepsPerMinute), power_w: r0(a.d.avgPower), load: r0(a.training_load), aerobic_te: r1(a.aerobic_te),
        effect: a.d.trainingEffectLabel || null, hr_zone_pct_z1_to_z5: (() => { const z = hrZoneSeconds(a), t = z.reduce((s, x) => s + x, 0); return t ? z.map(x => Math.round(x / t * 100)) : null; })(),
        temp_c: a.d.maxTemperature ?? null, body_battery_change: a.body_battery_delta ?? null })),
    },
    cycling: cyclingSection(rides, weightKg),
    other_activities: other.map(a => ({ date: a.date, type: a.type, minutes: r0((a.duration_s || 0) / 60), load: r0(a.training_load) })),
    all_sports: {
      weekly: weeklyTable(acts, start, end),
      load: loadMetrics(acts, end),
      total_hours: r1(sum(acts, a => a.duration_s) / 3600),
      total_activities: acts.length,
    },
    fitness_and_recovery: {
      vo2_max: vo2.length ? { first: r1(vo2[0].vo2_max), latest: r1(vo2[vo2.length - 1].vo2_max), low: r1(Math.min(...vo2.map(r => r.vo2_max))), high: r1(Math.max(...vo2.map(r => r.vo2_max))) } : null,
      blocks_oldest_to_newest: blocks.map(b => ({ from: b.from, to: b.to, ...b.recovery, vo2_max: b.vo2_max, avg_daily_steps: b.avg_daily_steps })),
      last_7_days: recoveryBlock(wellness.filter(r => r.date > addDays(end, -7))),
      hrv_status_last_7_days: daily.filter(r => r.date > addDays(end, -7) && r.hrv_status).map(r => r.hrv_status),
      weight: weights.length ? { first: r1(weights[0].weight_lbs), first_date: weights[0].date, latest: r1(lastWeight), latest_date: weights[weights.length - 1].date, weigh_ins: weights.length } : null,
      body_fat_pct_latest: (wellness.filter(r => r.body_fat_pct != null).pop() || {}).body_fat_pct ?? null,
    },
    data_gaps: [
      !rides.length ? "no cycling in the window" : rides.length < 4 ? `only ${rides.length} ride(s): cycling trends cannot be judged yet` : null,
      rides.length && !rides.some(a => a.avg_hr) ? "rides have no heart-rate data, so cycling efficiency and decoupling cannot be computed" : null,
      "per-second data (heart-rate drift within a run, pace decoupling) is not available; only per-activity summaries are",
    ].filter(Boolean),
  };
}
