// Turns bookmaker odds into probabilities for every score.

import { scoreMatrix, summarise } from './model.js';

export const RHO = -0.05;

// How often each score really happens, compared with what expected goals alone suggest: rows are home goals 0-4,
// columns away goals 0-4. Measured on 19,883 matches of nine leagues (2019/20 to 2024/25), pulled a little
// towards 1, and checked on 4,769 later ones.
const REAL = [
  [0.902, 1.007, 0.974, 0.959, 0.958],
  [1.035, 1.065, 1.089, 0.997, 1.031],
  [0.929, 1.069, 1.142, 1.064, 0.937],
  [0.918, 0.952, 1.039, 1.053, 1.009],
  [0.962, 0.871, 0.986, 1.079, 1.008],
];

/** American odds ("+165", -240, "EVEN") -> decimal odds, or null. */
export function toDecimal(v) {
  if (v === null || v === undefined || v === '') return null;
  if (/^even$/i.test(String(v).trim())) return 2;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) < 100) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / -n;
}

/** Decimal odds -> probabilities with the bookmaker's margin removed, or null if incomplete. */
export function implied(odds, power = 1) {
  if (!odds || odds.some((o) => !(o > 1))) return null;
  const raw = odds.map((o) => 1 / o);
  const total = raw.reduce((a, b) => a + b);
  if (total < 0.95 || total > 1.4) return null; // not a believable set of odds
  const p = raw.map((x) => (x / total) ** power);
  const s = p.reduce((a, b) => a + b);
  return p.map((x) => x / s);
}

/**
 * Decimal odds -> fair probabilities (Shin's method). Bookmakers take more margin on outsiders than on
 * favourites, so taking the same share off every price would understate favourites.
 */
export function fairChances(odds) {
  const even = implied(odds);
  if (!even) return null;
  const raw = odds.map((o) => 1 / o);
  const total = raw.reduce((a, b) => a + b);
  if (total <= 1) return even; // no margin to remove
  const share = (z) => raw.map((x) => (Math.sqrt(z * z + (4 * (1 - z) * x * x) / total) - z) / (2 * (1 - z)));
  let low = 0;
  let high = 0.5;
  for (let i = 0; i < 40; i++) {
    const z = (low + high) / 2;
    if (share(z).reduce((a, b) => a + b) > 1) low = z; else high = z;
  }
  const p = share(low);
  const s = p.reduce((a, b) => a + b);
  return p.map((x) => x / s);
}

const outcome = (x) => (x.h > x.a ? 0 : x.h === x.a ? 1 : 2);

/** The likeliest score that agrees with the predicted result. */
export function pickScore(p) {
  const probs = [p.pHome, p.pDraw, p.pAway];
  const pick = probs.indexOf(Math.max(...probs));
  const s = p.topScores.find((x) => outcome(x) === pick) ?? p.topScores[0];
  return `${s.h}-${s.a}`;
}

/** The chance of every score. Win, draw and loss add up to `target` or, without one, to what the expected goals say. */
export function scoreChances(xgHome, xgAway, target = null) {
  const scores = scoreMatrix(xgHome, xgAway, RHO);
  const sums = () => { const s = [0, 0, 0]; for (const x of scores) s[outcome(x)] += x.p; return s; };
  const want = target ?? sums();
  for (const x of scores) x.p *= REAL[x.h]?.[x.a] ?? 1;
  const got = sums();
  for (const x of scores) x.p *= want[outcome(x)] / got[outcome(x)];
  return scores;
}

// Groups of scores sold as one bet, by the name of their list on the betting site. X is any draw.
const GROUPS = {
  'Ris esatto a gruppi': ['0-0 1-0 0-1 1-1', '2-0 3-0 4-0', '2-1 3-1 4-1', '3-2 4-2 4-3', '2-2 3-3 4-4', '0-2 0-3 0-4', '1-2 1-3 1-4', '2-3 2-4 3-4'],
  'Cluster ris esatti': ['1-0 2-0 3-0', '0-1 0-2 0-3', '4-0 5-0 6-0', '0-4 0-5 0-6', '2-1 3-1 4-1', '1-2 1-3 1-4', '3-2 4-2 4-3 5-1', '2-3 2-4 3-4 1-5', 'X'],
  'Ris esatto multi 1': ['0-0 1-1', '2-2 3-3 4-4', '1-0 2-0 2-1', '0-1 0-2 1-2', '3-0 3-1 3-2', '0-3 1-3 2-3', '4-1 4-2 4-3', '1-4 2-4 3-4'],
  'Ris esatto multi 4': ['0-0 1-0 0-1 1-1', '2-0 2-1 3-0 3-1', '0-2 1-2 0-3 1-3', '2-2 2-3 3-2 3-3', '4-0 4-1 4-2 4-3', '0-4 1-4 2-4 3-4'],
  'Ris esatto multi 5': ['0-0 1-0 0-1', '2-0 3-0 4-0', '0-2 0-3 0-4', '1-1 2-1 1-2 2-2', '3-1 3-2 4-1 4-2', '1-3 2-3 1-4 2-4'],
};

/** The likeliest of these groups, the lists that sell it and the lowest price that pays for its risk. */
export function bestGroup(p) {
  if (!(p?.xgHome > 0 && p.xgAway > 0)) return null;
  const chance = new Map([['X', p.pDraw]]);
  for (const x of scoreChances(p.xgHome, p.xgAway, [p.pHome, p.pDraw, p.pAway])) chance.set(`${x.h}-${x.a}`, x.p);
  let best = null;
  for (const group of new Set(Object.values(GROUPS).flat())) {
    const scores = group.split(' ');
    const sum = scores.reduce((s, x) => s + chance.get(x), 0);
    if (!best || sum > best.p) best = { group, scores, p: sum };
  }
  const { group, ...rest } = best;
  return { ...rest, fair: Math.ceil(100 / best.p) / 100, lists: Object.keys(GROUPS).filter((k) => GROUPS[k].includes(group)) };
}

/** Finds the expected goals that best explain the odds, then matches win/draw/loss exactly. */
export function fromProbabilities(target, total = null) {
  const cost = (u, v) => {
    const s = scoreMatrix(Math.exp(u), Math.exp(v), RHO);
    const p = [0, 0, 0];
    let over = 0;
    let under = 0;
    for (const x of s) {
      p[outcome(x)] += x.p;
      if (total) { if (x.h + x.a > total.line) over += x.p; else if (x.h + x.a < total.line) under += x.p; }
    }
    let c = 0;
    for (let i = 0; i < 3; i++) c += (p[i] - target[i]) ** 2;
    if (total) c += (over / (over + under) - total.over) ** 2; // a total on the line is refunded
    return c;
  };
  let u = Math.log(1.4);
  let v = Math.log(1.1);
  let best = cost(u, v);
  for (let step = 0.4; step > 0.0005;) {
    let moved = false;
    for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const nu = Math.min(1.8, Math.max(-3, u + du * step));
      const nv = Math.min(1.8, Math.max(-3, v + dv * step));
      const c = cost(nu, nv);
      if (c < best - 1e-12) { best = c; u = nu; v = nv; moved = true; }
    }
    if (!moved) step /= 2;
  }
  return { xgHome: Math.exp(u), xgAway: Math.exp(v), ...summarise(scoreChances(Math.exp(u), Math.exp(v), target)) };
}

const triple = (o) => [o.home, o.draw, o.away];

/** A prediction from one or more bookmakers; several are averaged. */
export function predictFromOdds(list, total = null) {
  const probs = list.map((o) => fairChances(triple(o))).filter(Boolean);
  if (!probs.length) return null;
  const mean = [0, 1, 2].map((i) => probs.reduce((s, p) => s + p[i], 0) / probs.length);
  const ou = total && implied([total.over, total.under]);
  return fromProbabilities(mean, ou ? { line: total.line, over: ou[0] } : null);
}

/** The bookmaker's built-in profit on this market, as a percentage. */
export const margin = (o) => (triple(o).reduce((s, x) => s + 1 / x, 0) - 1) * 100;

/** How the market has moved since it opened, in percentage points: this is where news shows up. */
export function movement(odds) {
  const now = implied([odds.now.home, odds.now.draw, odds.now.away]);
  const open = odds.open && implied([odds.open.home, odds.open.draw, odds.open.away]);
  if (!now || !open) return null;
  return { home: (now[0] - open[0]) * 100, draw: (now[1] - open[1]) * 100, away: (now[2] - open[2]) * 100 };
}
