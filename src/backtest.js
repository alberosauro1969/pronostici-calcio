// Walk-forward backtest: every match is predicted using only earlier results.

import { LEAGUES, loadMatches } from './data.js';
import { assess, rate as rateTeams } from './assess.js';
import { implied, pickScore, predictFromOdds } from './odds.js';

const emptyScore = () => ({ n: 0, logLoss: 0, hits: 0 });
const emptyResult = () => ({
  app: emptyScore(), model: emptyScore(), market: emptyScore(), baseline: emptyScore(), calibration: [], goals: [], btts: [], exact: 0,
});
function add(score, probs, outcome) {
  score.n++;
  score.logLoss -= Math.log(Math.max(probs[outcome], 1e-9));
  if (probs.indexOf(Math.max(...probs)) === outcome) score.hits++;
}

export function evaluate(matches, testSeasons, options = {}) {
  const out = emptyResult();
  const test = matches.filter((m) => testSeasons.includes(m.season));
  let model = null;
  let fittedFor = null;
  let base = null;
  for (const m of test) {
    if (m.date !== fittedFor) {
      // Same window as the live bot: this season plus the two before it.
      const history = matches.filter((x) => x.date < m.date && x.season >= m.season - 2);
      model = rateTeams(history, { ...options, asOf: m.date });
      const c = [0, 0, 0];
      for (const x of history) c[x.hg > x.ag ? 0 : x.hg === x.ag ? 1 : 2]++;
      base = c.map((v) => v / history.length);
      fittedFor = m.date;
    }
    const market = implied(m.odds);
    if (!market) continue; // score all three on exactly the same matches
    const p = assess(model, m.home, m.away);
    const probs = [p.pHome, p.pDraw, p.pAway];
    const outcome = m.hg > m.ag ? 0 : m.hg === m.ag ? 1 : 2;
    add(out.model, probs, outcome);
    const [over, under] = m.over;
    const final = predictFromOdds([{ home: m.odds[0], draw: m.odds[1], away: m.odds[2] }], over > 1 && under > 1 ? { line: 2.5, over, under } : null);
    const shown = [final.pHome, final.pDraw, final.pAway];
    add(out.app, shown, outcome);
    out.goals.push([final.over25, m.hg + m.ag > 2 ? 1 : 0]);
    out.btts.push([final.btts, m.hg > 0 && m.ag > 0 ? 1 : 0]);
    if (pickScore(final) === `${m.hg}-${m.ag}`) out.exact++;
    add(out.market, market, outcome);
    add(out.baseline, base, outcome);
    shown.forEach((q, i) => out.calibration.push([q, i === outcome ? 1 : 0]));
  }
  return out;
}

export function merge(results) {
  const total = emptyResult();
  for (const r of results) {
    for (const k of ['app', 'model', 'market', 'baseline']) for (const f of ['n', 'logLoss', 'hits']) total[k][f] += r[k][f];
    for (const k of ['calibration', 'goals', 'btts']) total[k].push(...r[k]);
    total.exact += r.exact;
  }
  return total;
}

export async function backtest(leagues, testSeasons, options = {}) {
  const first = Math.min(...testSeasons) - 2;
  const last = Math.max(...testSeasons);
  const years = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const results = [];
  for (const code of leagues) {
    const matches = await loadMatches(code, years);
    results.push(evaluate(matches, testSeasons, { ...options, topTier: LEAGUES[code].topTier }));
  }
  return merge(results);
}

const rate = (list) => `${((100 * list.filter(([p, y]) => (p >= 0.5) === (y === 1)).length) / list.length).toFixed(1)}%`
  + `  (it expected ${((100 * list.reduce((s, [p]) => s + Math.max(p, 1 - p), 0)) / list.length).toFixed(1)}%)`;

export function formatBacktest(r) {
  if (!r.app.n) return 'No matches with odds to test on.';
  const row = (label, s) =>
    `${label.padEnd(22)}${((100 * s.hits) / s.n).toFixed(1).padStart(6)}%${(s.logLoss / s.n).toFixed(4).padStart(12)}`;
  const lines = [
    `${r.app.n} matches, each predicted using only earlier results`, '',
    `${''.padEnd(22)}${'correct'.padStart(7)}${'log loss'.padStart(12)}`,
    row('This app (odds)', r.app), row('Raw bookmaker odds', r.market), row('Team analysis alone', r.model), row('League averages only', r.baseline),
    '', 'Log loss: lower is better.', '',
    `Over/under 2.5 goals right:  ${rate(r.goals)}`, `Both teams to score right:   ${rate(r.btts)}`,
    `Exact score right:           ${((100 * r.exact) / r.app.n).toFixed(1)}%`,
    '', 'When the app says...   it happens',
  ];
  for (let lo = 0; lo < 1; lo += 0.1) {
    const bin = r.calibration.filter(([p]) => p >= lo && p < lo + 0.1);
    if (bin.length < 20) continue;
    const mean = (i) => (100 * bin.reduce((s, x) => s + x[i], 0)) / bin.length;
    lines.push(`${mean(0).toFixed(0).padStart(12)}%${mean(1).toFixed(0).padStart(14)}%   (${bin.length} cases)`);
  }
  return lines.join('\n');
}
