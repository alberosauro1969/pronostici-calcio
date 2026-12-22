// Turns raw match data into readable statistics, absences and reasons. No network access here.

import { normalise } from './data.js';

const DAY = 86_400_000;
const mean = (list) => {
  const ok = list.filter((x) => x !== null && x !== undefined);
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
};

/** League averages for a team this season; `side` limits them to home or away matches. */
export function seasonStats(matches, team, side = null) {
  const games = matches.flatMap((m) => {
    if (m.home === team && side !== 'away') {
      return [{ g: m.hg, c: m.ag, xg: m.hxg, xc: m.axg, s: m.hs, sa: m.as, t: m.hst, ta: m.ast, k: m.hc, ka: m.ac, y: m.hy, r: m.hr }];
    }
    if (m.away === team && side !== 'home') {
      return [{ g: m.ag, c: m.hg, xg: m.axg, xc: m.hxg, s: m.as, sa: m.hs, t: m.ast, ta: m.hst, k: m.ac, ka: m.hc, y: m.ay, r: m.ar }];
    }
    return [];
  });
  if (!games.length) return null;
  const share = (test) => games.filter(test).length / games.length;
  const avg = (key) => mean(games.map((x) => x[key]));
  return {
    played: games.length, wins: share((x) => x.g > x.c), draws: share((x) => x.g === x.c),
    points: mean(games.map((x) => (x.g > x.c ? 3 : x.g === x.c ? 1 : 0))),
    scored: avg('g'), conceded: avg('c'), xg: avg('xg'), xgAgainst: avg('xc'),
    shots: avg('s'), shotsAgainst: avg('sa'), onTarget: avg('t'), onTargetAgainst: avg('ta'),
    corners: avg('k'), cornersAgainst: avg('ka'), yellow: avg('y'), red: avg('r'),
    cleanSheets: share((x) => x.c === 0), failedToScore: share((x) => x.g === 0),
    over25: share((x) => x.g + x.c > 2), btts: share((x) => x.g > 0 && x.c > 0),
  };
}

/** Averages over the last few matches in every competition. */
export function recentStats(reports, teamId) {
  const rows = reports.map((r) => r.teams[teamId]).filter(Boolean);
  const keys = ['possession', 'shots', 'onTarget', 'corners', 'fouls', 'yellow'];
  const out = Object.fromEntries(keys.map((k) => [k, mean(rows.map((t) => t.stats[k] ?? null))]));
  return keys.some((k) => out[k] !== null) ? { matches: rows.length, ...out } : null;
}

export function topScorers(reports, teamId) {
  const goals = {};
  for (const r of reports) for (const [name, g] of Object.entries(r.teams[teamId]?.goals ?? {})) goals[name] = (goals[name] ?? 0) + g;
  return Object.entries(goals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, g]) => ({ name, goals: g }));
}

/** Players seen in recent matches, with how often they started. */
export function squadOf(reports, teamId) {
  const players = new Map();
  const complete = reports.filter((r) => r.teams[teamId]?.xi.length === 11);
  for (const r of complete) {
    const t = r.teams[teamId];
    for (const p of [...t.xi, ...t.bench]) if (!players.has(p.id)) players.set(p.id, { ...p, starts: 0 });
    for (const p of t.xi) players.get(p.id).starts++;
  }
  return [...players.values()].map((p) => ({ ...p, regular: complete.length >= 3 && p.starts / complete.length >= 0.6 }));
}

/**
 * Who may be missing, and how we know. `reports` run from oldest to newest.
 * certainty: "out" (official or confirmed line-up), "doubt", or "check" (a hint worth verifying).
 */
export function absences({ teamId, slug, kickoff, squad, reports, lineup, official, news }) {
  const out = new Map();
  const add = (name, certainty, reason, extra = {}) => {
    const p = squad.find((x) => normalise(x.name) === normalise(name));
    const key = normalise(name);
    const item = out.get(key) ?? { name, regular: p?.regular ?? false, certainty, reasons: [] };
    const order = ['out', 'doubt', 'check'];
    if (order.indexOf(certainty) < order.indexOf(item.certainty)) item.certainty = certainty;
    item.reasons.push({ text: reason, ...extra });
    out.set(key, item);
  };

  for (const p of official ?? []) {
    // Match official names to the squad list, which may use a shorter form.
    const full = normalise(p.name);
    const short = normalise(p.short ?? '');
    const known = squad.find((x) => {
      const n = normalise(x.name);
      return n === full || n === short || (n.split(' ').length > 1 && n.split(' ').every((w) => full.split(' ').includes(w)));
    });
    if (!known && p.minutes < 270) continue; // fringe players only add noise
    const certain = p.status === 'suspended' || p.chance === 0 || p.status === 'unavailable' || (p.status === 'injured' && !p.chance);
    const back = returnDate(p.note, kickoff);
    // The notes describe the next round; a later match may fall after the player's return.
    const level = back !== null && back <= kickoff ? 'check' : certain ? 'out' : 'doubt';
    add(known?.name ?? p.name, level, p.note || p.status);
    if (!known) out.get(full).regular = p.minutes >= 900;
  }

  const lastHere = reports.findLast((r) => r.slug === slug);
  for (const id of lastHere?.teams[teamId]?.red ?? []) {
    const p = squad.find((x) => x.id === id);
    if (p) add(p.name, 'doubt', 'Sent off in the last match of this competition, so probably suspended');
  }

  const last = reports.at(-1)?.teams[teamId];
  const lastDate = reports.at(-1)?.date ?? 0;
  const playedLast = new Set((last?.xi ?? []).map((p) => p.name));
  if (last?.xi.length === 11) {
    const there = new Set([...last.xi, ...last.bench].map((p) => p.id));
    for (const p of squad) if (p.regular && !there.has(p.id)) add(p.name, 'check', 'Regular starter who was not in the last match squad');
  }

  for (const n of news ?? []) {
    if (!n.topics.some((t) => t === 'injury' || t === 'suspension')) continue;
    for (const name of n.players) {
      if (n.date < lastDate + 2 * 3_600_000 && playedLast.has(name)) continue; // old news: they have started a match since
      const back = n.topics.includes('return');
      add(name, 'check', back ? 'In the news about a return' : 'Named in an injury or suspension headline', { title: n.title, link: n.link, source: n.source });
    }
  }

  // Good news about someone already on the list.
  for (const n of news ?? []) {
    if (!n.topics.includes('return')) continue;
    for (const name of n.players) {
      if (out.has(normalise(name))) add(name, 'check', 'In the news about a return', { title: n.title, link: n.link, source: n.source });
    }
  }

  let list = [...out.values()];
  if (lineup) {
    // The official line-up settles it: drop anyone who is in the squad, add regulars who are not starting.
    const starting = new Set(lineup.xi.map((p) => normalise(p.name)));
    const bench = new Set(lineup.bench.map((p) => normalise(p.name)));
    list = squad.filter((p) => p.regular && !starting.has(normalise(p.name))).map((p) => {
      const benched = bench.has(normalise(p.name));
      const why = out.get(normalise(p.name))?.reasons ?? [];
      return { name: p.name, regular: true, certainty: benched ? 'bench' : 'out', reasons: [{ text: benched ? 'On the bench' : 'Not in the squad' }, ...why] };
    });
  }
  const rank = { out: 0, doubt: 1, check: 2, bench: 3 };
  return list.map((x) => ({ ...x, reasons: dedupe(x.reasons).slice(0, 3) }))
    .sort((a, b) => rank[a.certainty] - rank[b.certainty] || b.regular - a.regular || a.name.localeCompare(b.name));
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Expected back 1 Jan" or "Suspended until 29 Dec" -> timestamp, or null. */
export function returnDate(note, near) {
  const m = /(?:back|until)\s+(\d{1,2})\s+([a-z]{3})/i.exec(note ?? '');
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (month < 0) return null;
  const year = new Date(near).getUTCFullYear();
  // No year is given: take the one closest to the match.
  return [year - 1, year, year + 1].map((y) => Date.UTC(y, month, +m[1]))
    .reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
}

const dedupe = (reasons) => reasons.filter((r, i) => reasons.findIndex((x) => x.text === r.text) === i);

const n1 = (x) => x.toFixed(1);
const pct = (p) => `${Math.round(p * 100)}%`;

/** Short, checkable statements behind a prediction. */
export function reasons({ match, home, away, movement, h2h, prediction, lineups }) {
  const out = [];
  const H = match.home.name;
  const A = match.away.name;
  if (movement) {
    const [side, change] = Math.abs(movement.home) >= Math.abs(movement.away) ? [H, movement.home] : [A, movement.away];
    if (Math.abs(change) >= 1.5) {
      out.push(`The odds have moved ${change > 0 ? 'towards' : 'away from'} ${side} since they opened (${change > 0 ? '+' : '−'}${n1(Math.abs(change))} points). Injuries, line-ups and other news usually show up here.`);
    } else out.push('The odds have barely moved since they opened, so no news has changed the picture much.');
  }
  if (home.season?.xg != null && away.season?.xg != null) {
    out.push(`Chances created per league match (expected goals): ${H} ${n1(home.season.xg)} and ${n1(home.season.xgAgainst)} allowed; ${A} ${n1(away.season.xg)} and ${n1(away.season.xgAgainst)} allowed.`);
  } else if (home.season && away.season) {
    out.push(`Goals per league match: ${H} ${n1(home.season.scored)} scored and ${n1(home.season.conceded)} conceded; ${A} ${n1(away.season.scored)} and ${n1(away.season.conceded)}.`);
  }
  if (!match.neutral && home.venue?.played >= 4 && away.venue?.played >= 4) {
    out.push(`${H} have won ${pct(home.venue.wins)} of their home league matches; ${A} have won ${pct(away.venue.wins)} away.`);
  }
  if (home.rest !== null && away.rest !== null && Math.abs(home.rest - away.rest) >= 2 && Math.min(home.rest, away.rest) <= 4) {
    const tired = home.rest < away.rest ? H : A;
    out.push(`${tired} have had less rest: ${Math.min(home.rest, away.rest)} days since their last match, against ${Math.max(home.rest, away.rest)}.`);
  }
  for (const [name, t] of [[H, home], [A, away]]) {
    const missing = t.absences.filter((x) => x.regular && x.certainty === 'out');
    if (missing.length) out.push(`${name} ${lineups ? 'are without regular starters' : 'are set to miss'} ${missing.slice(0, 4).map((x) => x.name).join(', ')}${missing.length > 4 ? ` and ${missing.length - 4} more` : ''}.`);
  }
  if (h2h.length >= 3) {
    const w = [0, 0, 0];
    for (const g of h2h) {
      const diff = (g.homeScore - g.awayScore) * (g.homeId === match.home.id ? 1 : -1);
      w[diff > 0 ? 0 : diff === 0 ? 1 : 2]++;
    }
    out.push(`Last ${h2h.length} meetings: ${H} won ${w[0]}, ${w[1]} drawn, ${A} won ${w[2]}.`);
  }
  if (prediction && Math.max(prediction.pHome, prediction.pDraw, prediction.pAway) < 0.45) out.push('No outcome stands out here: treat this one as open.');
  return out;
}

export const restDays = (kickoff, recent) => {
  const last = recent.filter((r) => r.date < kickoff - 12 * 3_600_000).at(-1);
  return last ? Math.round((kickoff - last.date) / DAY) : null;
};
