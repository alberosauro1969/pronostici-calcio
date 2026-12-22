// Turns bookmaker odds into probabilities for every score.

import { scoreMatrix, summarise } from './model.js';

// Odds slightly understate favourites. Raising probabilities to this power corrects it;
// chosen on 2023/24 and 2024/25, and it also helped on later, unseen matches.
export const SHARPEN = 1.1;
export const RHO = -0.05;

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

const outcome = (x) => (x.h > x.a ? 0 : x.h === x.a ? 1 : 2);

/** The likeliest score that agrees with the predicted result. */
export function pickScore(p) {
  const probs = [p.pHome, p.pDraw, p.pAway];
  const pick = probs.indexOf(Math.max(...probs));
  const s = p.topScores.find((x) => outcome(x) === pick) ?? p.topScores[0];
  return `${s.h}-${s.a}`;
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
  const scores = scoreMatrix(Math.exp(u), Math.exp(v), RHO);
  const got = [0, 0, 0];
  for (const x of scores) got[outcome(x)] += x.p;
  for (const x of scores) x.p *= target[outcome(x)] / got[outcome(x)];
  return { xgHome: Math.exp(u), xgAway: Math.exp(v), ...summarise(scores) };
}

const triple = (o) => [o.home, o.draw, o.away];

/** A prediction from one or more bookmakers; several are averaged. */
export function predictFromOdds(list, total = null) {
  const probs = list.map((o) => implied(triple(o))).filter(Boolean);
  if (!probs.length) return null;
  const mean = [0, 1, 2].map((i) => probs.reduce((s, p) => s + p[i], 0) / probs.length);
  const sharp = mean.map((p) => p ** SHARPEN);
  const sum = sharp.reduce((a, b) => a + b);
  const ou = total && implied([total.over, total.under]);
  return fromProbabilities(sharp.map((p) => p / sum), ou ? { line: total.line, over: ou[0] } : null);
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
