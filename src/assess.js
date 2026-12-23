// The general analysis of a match: how two teams compare, aspect by aspect, without looking at any odds.
//
// About twenty aspects were tested on the five big leagues, choosing with seasons 2019/20 to 2024/25 only.
// Goals and shots on target, shots, and points per match carry nearly all the information. Form, rest,
// past meetings, cards and corners added almost nothing once those are known: they are shown, not counted.

import { seasonStats } from './analysis.js';
import { seasonStart } from './data.js';
import { fit, predict, scoreMatrix, summarise } from './model.js';
import { RHO } from './odds.js';

// How a team's expected goals follow from the ratings (Poisson regression, seasons 2019/20 to 2024/25).
const W = { base: -0.3326, home: -0.0301, goals: 0.5876, goalsAgainst: -0.0225, shots: 0.3461, shotsAgainst: -0.1835, points: 0.0804, pointsAgainst: -0.0232 };
const SHOTS = { halfLife: 150, prior: 25, goalWeight: 1, newcomer: 0.85 };

/** Ratings of every team in a league, from results before `asOf` only. */
export function rate(matches, { asOf = Date.now(), topTier = true } = {}) {
  const past = matches.filter((m) => m.date < asOf);
  const goals = fit(past, { asOf, topTier });
  const shots = fit(past.map((m) => ({ ...m, hg: m.hs ?? m.hg * 9, ag: m.as ?? m.ag * 9, hst: null, ast: null })), { asOf, topTier, ...SHOTS });
  const now = seasonStart(new Date(asOf));
  const table = new Map();
  for (const m of past) {
    if (m.season !== now) continue;
    for (const [t, d] of [[m.home, m.hg - m.ag], [m.away, m.ag - m.hg]]) {
      const x = table.get(t) ?? { points: 0, played: 0 };
      x.points += d > 0 ? 3 : d === 0 ? 1 : 0;
      x.played++;
      table.set(t, x);
    }
  }
  // Four average matches are added, so the first weeks of a season do not count too much.
  const points = (t) => { const x = table.get(t); return ((x?.points ?? 0) + 5.4) / ((x?.played ?? 0) + 4); };
  return { goals, shots, points };
}

/** Chances of every result from the ratings alone. */
export function assess(r, home, away, { neutral = false } = {}) {
  const g = predict(r.goals, home, away, { neutral });
  const s = predict(r.shots, home, away, { neutral });
  const side = (own, other, atHome, k, o) => Math.exp(W.base + W.home * atHome + W.goals * Math.log(g[k]) + W.goalsAgainst * Math.log(g[o])
    + W.shots * Math.log(s[k]) + W.shotsAgainst * Math.log(s[o]) + W.points * r.points(own) + W.pointsAgainst * r.points(other));
  const h = side(home, away, neutral ? 0.5 : 1, 'xgHome', 'xgAway');
  const a = side(away, home, neutral ? 0.5 : 0, 'xgAway', 'xgHome');
  return { xgHome: h, xgAway: a, ...summarise(scoreMatrix(h, a, RHO)) };
}

// Shots, shots on target and corners. `spread`: how much results vary around the estimate, for one team
// and for both together, measured on 10,309 matches of eight leagues (2023/24 to December 2026).
const COUNTS = {
  shots: { of: ['hs', 'as'], fit: SHOTS, spread: [1.7, 1.33] },
  onTarget: { of: ['hst', 'ast'], fit: { ...SHOTS, prior: 10, newcomer: 0.8 }, spread: [1.15, 1.09] },
  corners: { of: ['hc', 'ac'], fit: { ...SHOTS, halfLife: 200, prior: 20, newcomer: 0.9 }, spread: [1.47, 1.16] },
};

export function rateCounts(matches, { asOf = Date.now(), topTier = true } = {}) {
  return Object.fromEntries(Object.entries(COUNTS).map(([k, c]) => {
    const [h, a] = c.of;
    const known = matches.filter((m) => m.date < asOf && Number.isFinite(m[h]) && Number.isFinite(m[a])).map((m) => ({ ...m, hg: m[h], ag: m[a], hst: null, ast: null }));
    return [k, known.length >= 30 ? fit(known, { asOf, topTier, ...c.fit }) : null];
  }));
}

/** Expected shots, shots on target and corners, each with the range that holds about three times in four. */
export function expectCounts(rates, home, away, { neutral = false } = {}) {
  const out = {};
  for (const [k, model] of Object.entries(rates)) {
    if (!model) continue;
    const p = predict(model, home, away, { neutral });
    const item = (mean, spread) => { const w = Math.sqrt(spread * mean); return { mean, low: Math.max(0, Math.round(mean - w)), high: Math.round(mean + w) }; };
    const [team, both] = COUNTS[k].spread;
    out[k] = { home: item(p.xgHome, team), away: item(p.xgAway, team), total: item(p.xgHome + p.xgAway, both) };
  }
  return Object.keys(out).length ? out : null;
}

const n1 = (x) => x.toFixed(1);
const known = (v, value) => (v === null ? NaN : value); // a figure the league's feed does not have
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const missing = (t) => t.absences.filter((x) => x.regular && (x.certainty === 'out' || x.certainty === 'doubt'));

/** Where each team of a league ranks in every aspect. Null until everyone has played a few matches. */
export function rankings({ season, teams, ratings }) {
  const stats = new Map(teams.map((t) => [t, { all: seasonStats(season, t), home: seasonStats(season, t, 'home'), away: seasonStats(season, t, 'away') }]));
  if (!ratings || [...stats.values()].some((s) => s.all.played < 4)) return null;
  const rank = (value) => {
    const all = teams.map((t) => [t, value(t, stats.get(t))]);
    if (all.some(([, v]) => !Number.isFinite(v))) return null;
    return new Map(all.map(([t, v]) => [t, { rank: 1 + all.filter(([, x]) => x > v + 1e-9).length, of: all.length }]));
  };
  const g = (t) => ratings.goals.rating(t);
  const s = (t) => ratings.shots.rating(t);
  return {
    stats,
    strength: rank((t, x) => x.all.points), attack: rank((t) => g(t).attack), defence: rank((t) => -g(t).defence),
    chances: rank((t, x) => known(x.all.shots, s(t).attack / s(t).defence)), home: rank((t, x) => x.home?.points), away: rank((t, x) => x.away?.points),
    corners: rank((t, x) => known(x.all.corners, x.all.corners - x.all.cornersAgainst)), discipline: rank((t, x) => known(x.all.yellow, -(x.all.yellow + 2 * x.all.red))),
  };
}

const text = {
  strength: (s) => `${n1(s.all.points)} points per match`,
  attack: (s) => `${n1(s.all.scored)} goals per match`,
  defence: (s) => `${n1(s.all.conceded)} conceded per match`,
  chances: (s) => (s.all.xg !== null ? `${n1(s.all.xg)} expected goals per match, ${n1(s.all.xgAgainst)} allowed` : `${n1(s.all.shots)} shots per match, ${n1(s.all.shotsAgainst)} allowed`),
  home: (s) => `${n1(s.home.points)} points per home match`,
  away: (s) => `${n1(s.away.points)} points per away match`,
  corners: (s) => `${n1(s.all.corners)} per match, ${n1(s.all.cornersAgainst)} allowed`,
  discipline: (s) => `${n1(s.all.yellow)} yellow cards per match`,
};
const LEAGUE = [['strength', 'Results this season', true], ['attack', 'Attack', true], ['defence', 'Defence', true], ['chances', 'Chances created and allowed', true],
  ['venue', 'Home and away record', false], ['corners', 'Corners', false], ['discipline', 'Discipline', false]];

/**
 * Every aspect as { key, title, counts, home, away, better }. Each side has `text` and, for league
 * figures, `rank` and `of`. `better` is 'home', 'away', 'even', or null when the two cannot be compared.
 * home, away: { league, team, ranks, recent, rest, absences }.
 */
export function aspects({ match, home, away, h2h = [] }) {
  const out = [];
  const better = (d, enough) => (d >= enough ? 'home' : d <= -enough ? 'away' : 'even');
  const same = home.league && home.league === away.league;
  for (const [key, title, counts] of LEAGUE) {
    if (key === 'venue' && match.neutral) continue;
    const side = (t, venue) => {
      const k = key === 'venue' ? venue : key;
      const place = t.ranks?.[k]?.get(t.team);
      return place ? { ...place, text: text[k](t.ranks.stats.get(t.team)) } : null;
    };
    const [h, a] = [side(home, 'home'), side(away, 'away')];
    if (!h && !a) continue;
    out.push({ key, title, counts, home: h, away: a, better: h && a && same ? better(a.rank - h.rank, Math.max(2, h.of * 0.15)) : null });
  }

  const form = (t) => {
    if (!t.recent.length) return null;
    const n = (r) => t.recent.filter((x) => x.result === r).length;
    return { points: (3 * n('W') + n('D')) / t.recent.length, text: `${n('W')} won, ${n('D')} drawn, ${n('L')} lost` };
  };
  const [fh, fa] = [form(home), form(away)];
  if (fh && fa) out.push({ key: 'form', title: 'Last five matches', counts: false, home: { text: fh.text }, away: { text: fa.text }, better: better(fh.points - fa.points, 0.6) });
  if (home.rest !== null && away.rest !== null) {
    const tired = Math.min(home.rest, away.rest) <= 4; // beyond that, more rest makes no difference
    out.push({ key: 'rest', title: 'Rest', counts: false, home: { text: plural(home.rest, 'day') }, away: { text: plural(away.rest, 'day') }, better: tired ? better(home.rest - away.rest, 2) : 'even' });
  }
  const [mh, ma] = [missing(home), missing(away)];
  const names = (l) => (l.length ? l.slice(0, 3).map((x) => x.name).join(', ') + (l.length > 3 ? ` and ${l.length - 3} more` : '') : 'Nobody confirmed');
  if (mh.length || ma.length) out.push({ key: 'absences', title: 'Regular starters missing or doubtful', counts: false, home: { text: names(mh) }, away: { text: names(ma) }, better: better(ma.length - mh.length, 1) });
  if (h2h.length >= 3) {
    const won = [0, 0];
    for (const g of h2h) {
      const d = (g.homeScore - g.awayScore) * (g.homeId === match.home.id ? 1 : -1);
      if (d) won[d > 0 ? 0 : 1]++;
    }
    const side = (n) => ({ text: `Won ${n} of the last ${h2h.length}` });
    out.push({ key: 'meetings', title: 'Past meetings', counts: false, home: side(won[0]), away: side(won[1]), better: better(won[0] - won[1], 2) });
  }
  return out;
}

const list = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]);

/** The analysis in two or three sentences. */
export function verdict(match, all, own) {
  const counted = all.filter((x) => x.counts && x.better);
  const of = (side, from) => from.filter((x) => x.better === side).map((x) => x.title.charAt(0).toLowerCase() + x.title.slice(1));
  const out = [];
  if (counted.length) {
    const [h, a] = [of('home', counted), of('away', counted)];
    if (h.length && a.length) out.push(`${match.home.name} are ahead on ${list(h)}; ${match.away.name} on ${list(a)}.`);
    else if (h.length || a.length) out.push(`${(h.length ? match.home : match.away).name} are ahead on ${list(h.length ? h : a)}, and behind on none of the main aspects.`);
    else out.push('The two teams are level on all the main aspects.');
  }
  const [h, a] = [of('home', all.filter((x) => !x.counts)), of('away', all.filter((x) => !x.counts))];
  const side = [h.length && `for ${match.home.name}, ${list(h)}`, a.length && `for ${match.away.name}, ${list(a)}`].filter(Boolean);
  if (side.length) out.push(`Smaller points in favour: ${side.join('; ')}.`);
  if (own) {
    const goals = own.xgHome + own.xgAway;
    out.push(`Expect ${goals >= 2.9 ? 'an open match with goals' : goals <= 2.3 ? 'a tight match with few goals' : 'a normal number of goals'}: about ${n1(goals)} in total.`);
  }
  return out.join(' ');
}
