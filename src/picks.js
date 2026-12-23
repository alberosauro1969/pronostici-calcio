// Compares every price on offer with the chance of the bet coming in, and keeps the best ones.
//
// Tested on 735 matches of the five big leagues (August to December 2026) at real opening prices.
// At 1.30-1.60, taking any match bet lost 7%; the best-value one per match broke even (-0.2%, +-5).
// Player bets carry a far bigger margin: any of them lost 37%, the best-value ones about 8% (+-8).
// Above 3.50 even the best-value bets lost heavily, so the risky page stops there.

import { scoreMatrix } from './model.js';
import { RHO } from './odds.js';

export const RANGES = { best: [1.3, 1.6], risky: [2, 3.5] };
export const WIDE = [1.2, 2]; // for a match's own pick, when nothing is on offer at 1.30-1.60
const TOO_GOOD = 0.2; // a price this far above its worth is nearly always out of date or misread
const SKIP = /^[HA]U0\.5$/; // "team does not score": on 4,248 matches its chance was overestimated

/* ---------- match bets ---------- */

const outcome = { 1: (h, a) => h > a, X: (h, a) => h === a, 2: (h, a) => h < a, '1X': (h, a) => h >= a, X2: (h, a) => h <= a, 12: (h, a) => h !== a, GG: (h, a) => h > 0 && a > 0, NG: (h, a) => h === 0 || a === 0 };

/** Keys: 1 X 2 1X X2 12 GG NG, O2.5 U2.5 (match goals), HO1.5 AU0.5 (home or away team's goals). */
export function matchBetWon(key, h, a) {
  if (outcome[key]) return outcome[key](h, a);
  const [, side, dir, line] = /^([HA]?)([OU])([\d.]+)$/.exec(key);
  const goals = side === 'H' ? h : side === 'A' ? a : h + a;
  return dir === 'O' ? goals > +line : goals < +line;
}

const OUTCOME_TEXT = {
  1: (H) => `${H} to win`, X: () => 'Draw', 2: (H, A) => `${A} to win`, '1X': (H) => `${H} win or draw`, X2: (H, A) => `${A} win or draw`,
  12: () => 'No draw', GG: () => 'Both teams to score', NG: () => 'Not both teams to score',
};
function matchBetText(key, H, A) {
  if (OUTCOME_TEXT[key]) return OUTCOME_TEXT[key](H, A);
  const [, side, dir, line] = /^([HA]?)([OU])([\d.]+)$/.exec(key);
  return `${side ? `${side === 'H' ? H : A} ` : ''}${dir === 'O' ? 'over' : 'under'} ${line} goals`.replace(/^[ou]/, (c) => c.toUpperCase());
}

/** The chance of any match bet, from the same score probabilities as the prediction. */
function chances(p) {
  const scores = scoreMatrix(p.xgHome, p.xgAway, RHO);
  const want = [p.pHome, p.pDraw, p.pAway];
  const got = [0, 0, 0];
  const side = (x) => (x.h > x.a ? 0 : x.h === x.a ? 1 : 2);
  for (const x of scores) got[side(x)] += x.p;
  return (key) => scores.reduce((s, x) => s + (matchBetWon(key, x.h, x.a) ? (x.p * want[side(x)]) / got[side(x)] : 0), 0);
}

/* ---------- player bets ---------- */

// Order of the numbers kept for every player in a match report (see espn.js).
export const PLAYER_STATS = ['shots', 'onTarget', 'goals', 'assists', 'fouls', 'fouled', 'saves', 'cards'];

// `w`: how much to trust the price, the player's last matches and how often they start (logistic
// regression on matches until 7 November 2026, checked on later ones). `usual`: average per start by position.
const PLAYER_BETS = {
  shots: { w: [-0.877, 0.441, 0.466, 0.404], usual: { G: 0, D: 0.589, M: 1.238, F: 2.134 }, text: (k) => `${k}+ shot${k > 1 ? 's' : ''}`, noun: 'shots' },
  onTarget: { w: [-1.085, 0.659, 0.325, 0.679], usual: { G: 0, D: 0.159, M: 0.401, F: 0.835 }, text: (k) => `${k}+ shot${k > 1 ? 's' : ''} on target`, noun: 'shots on target' },
  goals: { w: [-0.685, 0.804, 0.238, 0.516], usual: { G: 0, D: 0.041, M: 0.116, F: 0.295 }, text: () => 'to score', noun: 'goals' },
  assists: { w: [-0.556, 0.798, 0.321, 0.49], usual: { G: 0.004, D: 0.043, M: 0.109, F: 0.129 }, text: () => 'to make an assist', noun: 'assists' },
  fouls: { w: [-1.276, 0.73, 0.264, 0.613], usual: { G: 0.011, D: 0.937, M: 1.031, F: 0.977 }, text: (k) => `to commit ${k}+ foul${k > 1 ? 's' : ''}`, noun: 'fouls committed' },
  fouled: { w: [-0.888, 0.422, 0.529, 0.45], usual: { G: 0.148, D: 0.708, M: 1.062, F: 1.168 }, text: (k) => `to be fouled ${k}+ time${k > 1 ? 's' : ''}`, noun: 'fouls won' },
  saves: { w: [-0.174, 0.833, 0.118, -0.174], usual: { G: 3.2, D: 0, M: 0, F: 0 }, text: (k) => `${k}+ save${k > 1 ? 's' : ''}`, noun: 'saves' },
  cards: { w: [-1.071, 1.026, 0.049, 0.851], usual: { G: 0.03, D: 0.173, M: 0.149, F: 0.106 }, text: () => 'to be booked', noun: 'cards' },
};
const area = (pos) => (/^G/.test(pos) ? 'G' : /B|^D|CD/.test(pos) ? 'D' : /F|ST|W/.test(pos) ? 'F' : 'M');
const logit = (p) => { const q = Math.min(0.97, Math.max(0.02, p)); return Math.log(q / (1 - q)); };
const atLeast = (mean, k) => { let t = Math.exp(-mean); let s = 0; for (let i = 0; i < k; i++) { s += t; t *= mean / (i + 1); } return 1 - s; };

/** Every player's appearances in their team's last matches: id -> { name, pos, games, starts }. */
export function playerForm(reports, teamId) {
  const out = new Map();
  for (const r of reports) {
    for (const [id, [name, pos, started, ...stats]] of Object.entries(r.teams[teamId]?.apps ?? {})) {
      const x = out.get(id) ?? { name, pos: 'M', games: [], starts: 0, teamId };
      if (started) { x.pos = pos; x.starts++; }
      x.games.push(stats);
      out.set(id, x);
    }
  }
  return out;
}

function playerChance(stat, k, price, form) {
  const b = PLAYER_BETS[stat];
  const i = PLAYER_STATS.indexOf(stat);
  const n = form.games.length;
  const mean = (form.games.reduce((s, g) => s + g[i], 0) + 3 * b.usual[area(form.pos)]) / (n + 3);
  const x = [1, logit(1 / price), logit(atLeast(mean, k)), form.starts / n];
  return 1 / (1 + Math.exp(-x.reduce((s, v, j) => s + v * b.w[j], 0)));
}

/** Only players who have played at least three of the last five matches and nearly always start. */
const regular = (form) => form && form.games.length >= 3 && form.starts / form.games.length >= 0.8;

export function betWon(key, h, a, report = null) {
  if (!key.startsWith('P:')) return matchBetWon(key, h, a);
  const [, stat, k, id] = key.split(':');
  const app = Object.values(report?.teams ?? {}).map((t) => t.apps?.[id]).find(Boolean);
  return app ? app[3 + PLAYER_STATS.indexOf(stat)] >= +k : null; // null: did not play, so the stake is returned
}

/* ---------- choosing ---------- */

/** The same bet at several bookmakers becomes one, at the best price. */
function bestPrices(offers) {
  const by = new Map();
  for (const o of offers) {
    const old = by.get(o.key);
    if (!old || o.price > old.price) by.set(o.key, { ...o, others: [...(old ? [{ book: old.book, price: old.price }, ...old.others] : [])] });
    else old.others.push({ book: o.book, price: o.price });
  }
  return [...by.values()];
}

/**
 * All bets of one match within the two price ranges, with their chance and value, and `single`: the match's own pick.
 * `model` is the team analysis: its own chance is shown next to each match bet, but does not change the choice,
 * because on 9,651 matches mixing it with the odds made the bets worse.
 * offers: [{ key, price, book }]; form: Map of player id -> playerForm; skip(form) leaves out players who may not play.
 */
export function evaluate(offers, prediction, { form = new Map(), skip = () => false, model = null } = {}) {
  if (prediction?.source !== 'odds' || prediction.xgHome === undefined) return { bets: [], single: null, compared: 0 };
  const chance = chances(prediction);
  const own = model && chances(model);
  const bets = [];
  const spare = [];
  for (const o of bestPrices(offers)) {
    const range = Object.keys(RANGES).find((r) => o.price >= RANGES[r][0] && o.price <= RANGES[r][1]);
    const near = !range && o.price >= WIDE[0] && o.price <= WIDE[1] && !o.key.startsWith('P:');
    if (!(range || near) || SKIP.test(o.key)) continue;
    let p;
    let who = null;
    if (o.key.startsWith('P:')) {
      const [, stat, k, id] = o.key.split(':');
      who = form.get(id);
      if (!regular(who) || skip(who)) continue;
      p = playerChance(stat, +k, o.price, who);
    } else p = chance(o.key);
    const value = p * o.price - 1;
    if (value < TOO_GOOD) (range ? bets : spare).push({ ...o, p, value, range, form: who, own: who || !own ? null : own(o.key) });
  }
  for (const list of [bets, spare]) list.sort((a, b) => b.value - a.value);
  return { bets, single: bets.find((b) => b.range === 'best') ?? spare[0] ?? null, compared: offers.length };
}

const n1 = (x) => x.toFixed(1);
const pct = (x) => `${Math.round(x * 100)}%`;

/** What recent matches say about a bet. */
function background(bet, match, { home, away, homeVenue, awayVenue } = {}) {
  const { key, form } = bet;
  if (form) {
    const [, stat, k] = key.split(':');
    const i = PLAYER_STATS.indexOf(stat);
    const done = form.games.filter((g) => g[i] >= +k).length;
    return [`Did this in ${done} of the last ${form.games.length} matches played`, `${n1(form.games.reduce((s, g) => s + g[i], 0) / form.games.length)} ${PLAYER_BETS[stat].noun} per match`];
  }
  const out = [];
  const H = match.home.name;
  const A = match.away.name;
  if (!home || !away) return out;
  if (outcome[key] && key !== 'GG' && key !== 'NG') {
    if (!match.neutral && homeVenue?.played >= 4 && awayVenue?.played >= 4) out.push(`${H} won ${pct(homeVenue.wins)} at home, ${A} ${pct(awayVenue.wins)} away`);
    out.push(`Points per match: ${n1(home.points)} and ${n1(away.points)}`);
  } else if (key === 'GG' || key === 'NG') out.push(`Both teams scored in ${pct(home.btts)} of ${H} matches and ${pct(away.btts)} of ${A} matches`);
  else if (/^[HA]/.test(key)) { const [T, t, o] = key[0] === 'H' ? [H, home, away] : [A, away, home]; out.push(`${T} score ${n1(t.scored)} per match, their opponents concede ${n1(o.conceded)}`); } else out.push(`Goals per match: ${n1(home.scored + home.conceded)} with ${H}, ${n1(away.scored + away.conceded)} with ${A}`);
  return out;
}

export function describe(bet, match, stats = {}) {
  const player = bet.form;
  const [, stat, k] = bet.key.split(':');
  return {
    id: match.id, slug: match.slug, date: match.date, key: bet.key, range: bet.range, kind: player ? 'player' : 'match',
    text: player ? `${player.name} ${PLAYER_BETS[stat].text(+k)}` : matchBetText(bet.key, match.home.name, match.away.name),
    price: Math.floor(bet.price * 100 + 1e-6) / 100, book: bet.book, others: bet.others.map((o) => ({ book: o.book, price: Math.floor(o.price * 100 + 1e-6) / 100 })),
    p: bet.p, own: bet.own ?? null, value: bet.value, fair: Math.ceil(100 / bet.p) / 100, background: background(bet, match, stats),
  };
}

const CROWD = 6;
/** The best value of the coming days: one bet per match, looking further ahead only if there are too few. */
export function bestBets(all, now = Date.now()) {
  const choose = (test, size) => {
    let list = [];
    for (const days of [2, 4, 7]) {
      const seen = new Set();
      list = all.filter((b) => test(b) && b.date > now && b.date < now + days * 86_400_000)
        .sort((a, b) => b.value - a.value).filter((b) => !seen.has(b.id) && seen.add(b.id));
      if (list.length >= size) break;
    }
    return list.slice(0, size);
  };
  return Object.fromEntries(Object.keys(RANGES).map((range) => {
    const top = choose((b) => b.range === range, CROWD);
    const keys = new Set(top.map((b) => `${b.id}|${b.key}`));
    return [range, { top, players: choose((b) => b.range === range && b.kind === 'player' && !keys.has(`${b.id}|${b.key}`), CROWD) }];
  }));
}
