// Time-weighted Dixon-Coles model.
//
//   home goals ~ Poisson(base * homeAdv * attack[home] * defence[away])
//   away goals ~ Poisson(base *           attack[away] * defence[home])
//
// attack > 1 means scores more than average; defence > 1 means concedes more.
// Each rating has a Gamma prior, which pulls teams with little data towards average.

import { DAY } from './data.js';

// Tuned on 2023/24 and 2024/25 in the five big leagues; later seasons were not used.
export const DEFAULTS = {
  halfLife: 240, // days until a result counts half as much
  prior: 2, // prior strength, in expected goals
  goalWeight: 0.75, // 1 = goals only; the rest comes from shots on target
  newcomer: 0.7, // prior attack of promoted sides (their defence prior is the inverse)
};

const MAX_GOALS = 10;

/** Dixon-Coles correction for the four low scores. */
function tau(h, a, lh, la, rho) {
  if (h === 0 && a === 0) return 1 - lh * la * rho;
  if (h === 0 && a === 1) return 1 + lh * rho;
  if (h === 1 && a === 0) return 1 + la * rho;
  if (h === 1 && a === 1) return 1 - rho;
  return 1;
}

export function fit(matches, { asOf = Date.now(), topTier = true, ...options } = {}) {
  const o = { ...DEFAULTS, ...options };
  const data = matches.filter((m) => m.date < asOf);
  if (data.length < 30) throw new Error('Not enough results to build a model for this league yet.');

  const latest = Math.max(...data.map((m) => m.season));
  const previous = new Set(data.filter((m) => m.season === latest - 1).flatMap((m) => [m.home, m.away]));
  const priorFor = (t) => {
    const isNew = topTier && previous.size > 0 && !previous.has(t);
    return isNew ? { attack: o.newcomer, defence: 1 / o.newcomer } : { attack: 1, defence: 1 };
  };

  const names = [...new Set(data.flatMap((m) => [m.home, m.away]))];
  const index = new Map(names.map((t, i) => [t, i]));
  const priors = names.map(priorFor);

  // Shots on target -> goals conversion rate, so the two can be blended.
  let goals = 0;
  let shots = 0;
  for (const m of data) if (m.hst !== null && m.ast !== null) { goals += m.hg + m.ag; shots += m.hst + m.ast; }
  const conv = shots ? goals / shots : 0;

  const rows = data.map((m) => {
    const blend = (g, s) => (s === null || !conv ? g : o.goalWeight * g + (1 - o.goalWeight) * conv * s);
    const both = m.hst !== null && m.ast !== null;
    return {
      h: index.get(m.home), a: index.get(m.away), hg: m.hg, ag: m.ag,
      y: blend(m.hg, both ? m.hst : null), z: blend(m.ag, both ? m.ast : null),
      w: 0.5 ** ((asOf - m.date) / DAY / o.halfLife),
    };
  });

  const n = names.length;
  const attack = priors.map((p) => p.attack);
  const defence = priors.map((p) => p.defence);
  let base = 1.3;
  let homeAdv = 1.2;

  // Coordinate ascent: every update below is the exact maximum given the others.
  for (let iter = 0; iter < 200; iter++) {
    let change = 0;
    const update = (values, key) => {
      const top = priors.map((p) => o.prior * p[key]);
      const bottom = new Array(n).fill(o.prior);
      for (const r of rows) {
        const [i, j] = key === 'attack' ? [r.h, r.a] : [r.a, r.h];
        const other = key === 'attack' ? defence : attack;
        // i faces the home side's goals, j the away side's.
        top[i] += r.w * r.y;
        bottom[i] += r.w * base * homeAdv * other[key === 'attack' ? r.a : r.h];
        top[j] += r.w * r.z;
        bottom[j] += r.w * base * other[key === 'attack' ? r.h : r.a];
      }
      for (let i = 0; i < n; i++) {
        const v = top[i] / bottom[i];
        change = Math.max(change, Math.abs(v - values[i]));
        values[i] = v;
      }
    };
    update(attack, 'attack');
    update(defence, 'defence');

    let hy = 0, hx = 0, ay = 0, ax = 0;
    for (const r of rows) {
      hy += r.w * r.y; hx += r.w * attack[r.h] * defence[r.a];
      ay += r.w * r.z; ax += r.w * attack[r.a] * defence[r.h];
    }
    const newBase = ay / ax;
    const newHome = hy / hx / newBase;
    change = Math.max(change, Math.abs(newBase - base), Math.abs(newHome - homeAdv));
    base = newBase;
    homeAdv = newHome;
    if (change < 1e-6) break;
  }

  // Low-score correction, fitted to actual goals.
  let rho = 0;
  let best = -Infinity;
  for (let r = -0.2; r <= 0.1001; r += 0.01) {
    let ll = 0;
    for (const x of rows) {
      if (x.hg > 1 || x.ag > 1) continue;
      const lh = base * homeAdv * attack[x.h] * defence[x.a];
      const la = base * attack[x.a] * defence[x.h];
      ll += x.w * Math.log(Math.max(tau(x.hg, x.ag, lh, la, r), 1e-9));
    }
    if (ll > best) { best = ll; rho = r; }
  }

  const rating = (t) => {
    const i = index.get(t);
    return i === undefined ? priorFor(t) : { attack: attack[i], defence: defence[i] };
  };
  return { base, homeAdv, rho, rating, lastResult: data.at(-1).date };
}

/** Probability of every score, given each side's expected goals. */
export function scoreMatrix(lh, la, rho) {
  const poisson = (l) => {
    const p = [Math.exp(-l)];
    for (let k = 1; k <= MAX_GOALS; k++) p.push((p[k - 1] * l) / k);
    return p;
  };
  const ph = poisson(lh);
  const pa = poisson(la);
  const scores = [];
  let total = 0;
  for (let i = 0; i <= MAX_GOALS; i++) {
    for (let j = 0; j <= MAX_GOALS; j++) {
      const p = Math.max(0, ph[i] * pa[j] * tau(i, j, lh, la, rho));
      scores.push({ h: i, a: j, p });
      total += p;
    }
  }
  for (const x of scores) x.p /= total;
  return scores;
}

export function summarise(scores) {
  const sum = (test) => scores.reduce((s, x) => s + (test(x) ? x.p : 0), 0);
  return {
    pHome: sum((x) => x.h > x.a),
    pDraw: sum((x) => x.h === x.a),
    pAway: sum((x) => x.h < x.a),
    over15: sum((x) => x.h + x.a > 1),
    over25: sum((x) => x.h + x.a > 2),
    over35: sum((x) => x.h + x.a > 3),
    btts: sum((x) => x.h > 0 && x.a > 0),
    topScores: [...scores].sort((x, y) => y.p - x.p).slice(0, 6),
  };
}

export function predict(model, home, away, { neutral = false } = {}) {
  const h = model.rating(home);
  const a = model.rating(away);
  // On neutral ground, split the home advantage evenly.
  const edge = neutral ? Math.sqrt(model.homeAdv) : 1;
  const lh = (model.base * model.homeAdv * h.attack * a.defence) / edge;
  const la = model.base * a.attack * h.defence * edge;
  return { xgHome: lh, xgAway: la, ...summarise(scoreMatrix(lh, la, model.rho)) };
}
