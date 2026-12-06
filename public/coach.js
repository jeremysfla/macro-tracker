// AI coach support: the 90-day Garmin training analysis that is handed to the
// model, and the Markdown renderer for its replies.
// Uses globals from app.js: authHeaders, todayKey, esc.

const COACH_MODEL = 'claude-opus-5-5';
const COACH_ANALYSIS_DAYS = 90;
const COACH_ANALYSIS_TTL_MS = 30 * 60 * 1000;

const COACH_BRIEF = `You are also Jeremy's running and cycling coach. The JSON below is computed from every activity his Garmin recorded in the look-back window, plus his daily Garmin wellness data. It is the source of truth for his training: where the older shoe-log or run lists elsewhere in your context disagree with it, trust this.

When he asks about training, progress or fitness, reason from these numbers the way an experienced endurance coach would. Compare the three blocks to see direction. Separate real fitness change from conditions such as heat, terrain, a race taper or post-race recovery. Tie the training picture to recovery (HRV, resting heart rate, sleep), weight and his calorie target when they bear on the answer. Say plainly when the data is too thin to judge, for example a single ride, and name what data would settle it. Quote the numbers you rely on.

He reads on a phone. Lead with the answer in one or two sentences. For longer answers use short ## headings, bullets for lists, and a table only to compare blocks, weeks or sessions, with at most four columns. Bold the key numbers. Paces are minutes per mile, distances are miles, weight is pounds.`;

const COACH_PROMPTS = {
  analysis: `Give me a full coach's analysis of my last 90 days of training. Start with the headline: am I getting fitter, holding, or slipping? Then cover aerobic fitness (efficiency factor, pace against heart rate, VO2 max) across the three blocks; intensity distribution and whether my easy days are actually easy; volume, long runs, load, the acute-to-chronic ratio and consistency; running form (cadence, stride, ground contact, vertical ratio, power); best efforts and race predictions against what I actually ran; cycling; and recovery, weight and overall fitness. Finish with the three changes that would help most over the next four weeks.`,
  form: `Analyze my running form and economy over the last 90 days: cadence, stride length, ground contact time, vertical oscillation and ratio, running power and speed per watt. What has changed across the three blocks, what does it say about my efficiency, and which one or two things should I work on?`,
  cycling: `Analyze my cycling from the Garmin data the way a cycling coach would: power curve, estimated FTP and watts per kilo, normalized power, variability index, intensity factor and TSS, cadence, left/right balance and time in power zones. Tell me what the numbers say, how riding should fit alongside my running, and what you can't judge yet.`,
};

let _coachAnalysis = null;   // { date, fetched, text }

// System-prompt block holding the analysis; null when Garmin data isn't available
async function coachAnalysisBlock() {
  const today = todayKey();
  const fresh = _coachAnalysis && _coachAnalysis.date === today && Date.now() - _coachAnalysis.fetched < COACH_ANALYSIS_TTL_MS;
  if (!fresh) {
    try {
      const res = await fetch(`/api/garmin/analysis?date=${today}&days=${COACH_ANALYSIS_DAYS}`, { headers: authHeaders() });
      const d = await res.json();
      if (res.ok && d.ok && d.all_sports && d.all_sports.total_activities > 0) {
        _coachAnalysis = { date: today, fetched: Date.now(), text: `${COACH_BRIEF}\n\nGARMIN TRAINING ANALYSIS (${d.window.from} to ${d.window.to}):\n${JSON.stringify(d)}` };
      }
    } catch (_) { /* offline: fall back to the last copy, or none */ }
  }
  return _coachAnalysis ? { type: 'text', text: _coachAnalysis.text, cache_control: { type: 'ephemeral' } } : null;
}

// The deep-analysis buttons think harder (and longer) than an ordinary question
let _coachEffort = 'medium';
function coachQuickPrompt(key) {
  if (!COACH_PROMPTS[key]) return;
  _coachEffort = 'high';
  claudeQuickPrompt(COACH_PROMPTS[key]);
}
function coachTakeEffort() {
  const e = _coachEffort;
  _coachEffort = 'medium';
  return e;
}

// The calorie plan the home screen is showing, so the coach's advice agrees with it
function coachPlanNote() {
  const p = getStorage('goalPlan', null);
  if (!p || !p.active || p.date !== todayKey()) return '';
  return `\n\nCURRENT CALORIE PLAN (this is what the app's home screen shows today; it replaces any older goal or target mentioned above): goal ${p.goal_weight} lb by ${p.goal_date}, ${p.days_left} days left. Trend weight ${p.trend_weight} lb from ${p.weigh_ins} recent weigh-in(s). Non-exercise burn about ${p.base_burn} kcal/day from Garmin. Base target ${p.macros.calories} kcal (protein ${p.macros.protein} g, carbs ${p.macros.carbs} g, fat ${p.macros.fat} g), a deficit of ${p.deficit} kcal/day, about ${p.lbs_per_week} lb/week; the deficit is capped at 750 and the base never goes below 1,500. Net workout calories from Garmin are added back in full on top of the base: today ${p.exercise_net_today} kcal, so today's target is ${p.target_today} kcal. At this pace the projection is ${p.projected_weight} lb on the goal date${p.projected_goal_date ? ` and ${p.goal_weight} lb around ${p.projected_goal_date}` : ''}. If you think this plan should change, say so and explain why, but treat these as his current targets.`;
}

// One line of the model's thinking summary, shown while it works
function coachThinkingLine(summary) {
  const lines = String(summary || '').split('\n').map(s => s.replace(/[*#`]/g, '').trim()).filter(Boolean);
  const last = lines[lines.length - 1] || '';
  return last.length > 110 ? last.slice(0, 107) + '…' : last;
}

// ── Markdown → HTML for coach replies ───────────────────────────────────
// Covers what the model writes: headings, paragraphs, bold/italic/code, bullet
// and numbered lists (one level of nesting), tables, quotes and rules.
function _mdInline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1');
}

function _mdTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
}

function coachMarkdown(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  let para = [], list = null;   // list = { tag, items: [{ html, sub: [] }] }

  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(_mdInline).join('<br>')}</p>`); para = []; } };
  const flushList = () => {
    if (!list) return;
    out.push(`<${list.tag}>` + list.items.map(it =>
      `<li>${it.html}${it.sub.length ? `<ul>${it.sub.map(s => `<li>${s}</li>`).join('')}</ul>` : ''}</li>`).join('') + `</${list.tag}>`);
    list = null;
  };
  const flush = () => { flushPara(); flushList(); };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], line = raw.trim();
    if (!line) { flush(); continue; }

    const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (heading) { flush(); const lvl = Math.min(4, heading[1].length + 1); out.push(`<h${lvl}>${_mdInline(heading[2])}</h${lvl}>`); continue; }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flush(); out.push('<hr>'); continue; }

    // Table: a header row followed by a |---|---| separator
    if (line.includes('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(lines[i + 1].trim())) {
      flush();
      const head = _mdTableRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|')) { rows.push(_mdTableRow(lines[i])); i++; }
      i--;
      out.push('<div class="coach-table"><table><thead><tr>' + head.map(c => `<th>${_mdInline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + rows.map(r => '<tr>' + head.map((_, k) => `<td>${_mdInline(r[k] || '')}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>');
      continue;
    }

    const bullet = raw.match(/^(\s*)[-*•]\s+(.+)$/), numbered = raw.match(/^(\s*)\d+[.)]\s+(.+)$/);
    if (bullet || numbered) {
      flushPara();
      const m = bullet || numbered, indent = m[1].length, tag = bullet ? 'ul' : 'ol';
      if (list && indent >= 2 && list.items.length) { list.items[list.items.length - 1].sub.push(_mdInline(m[2])); continue; }
      if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
      list.items.push({ html: _mdInline(m[2]), sub: [] });
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) { flush(); out.push(`<blockquote>${_mdInline(quote[1])}</blockquote>`); continue; }

    // A plain line directly under a list item continues that item
    if (list && /^\s{2,}\S/.test(raw) && list.items.length) { list.items[list.items.length - 1].html += ' ' + _mdInline(line); continue; }
    flushList();
    para.push(line);
  }
  flush();
  return out.join('');
}
