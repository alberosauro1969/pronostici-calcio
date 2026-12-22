// Fixtures, live odds, line-ups and match statistics from ESPN's public feed.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Cache, getJson } from './http.js';
import { toDecimal } from './odds.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const MIN = 60_000;

// `csv` is the league's code in the results feed; `lang` picks the language of the news search.
export const COMPETITIONS = [
  { slug: 'ita.1', name: 'Serie A', csv: 'I1', lang: 'it' },
  { slug: 'ita.super_cup', name: 'Supercoppa Italiana', lang: 'it' },
  { slug: 'ita.coppa_italia', name: 'Coppa Italia', lang: 'it' },
  { slug: 'uefa.champions', name: 'Champions League' },
  { slug: 'uefa.europa', name: 'Europa League' },
  { slug: 'uefa.europa.conf', name: 'Conference League' },
  { slug: 'eng.1', name: 'Premier League', csv: 'E0', lang: 'en' },
  { slug: 'esp.1', name: 'La Liga', csv: 'SP1', lang: 'es' },
  { slug: 'ger.1', name: 'Bundesliga', csv: 'D1', lang: 'de' },
  { slug: 'fra.1', name: 'Ligue 1', csv: 'F1', lang: 'fr' },
  { slug: 'ita.2', name: 'Serie B', csv: 'I2', lang: 'it' },
  { slug: 'eng.2', name: 'Championship', csv: 'E1', lang: 'en' },
  { slug: 'ned.1', name: 'Eredivisie', csv: 'N1', lang: 'nl' },
  { slug: 'por.1', name: 'Primeira Liga', csv: 'P1', lang: 'pt' },
  { slug: 'eng.fa', name: 'FA Cup', lang: 'en' },
  { slug: 'eng.league_cup', name: 'League Cup', lang: 'en' },
  { slug: 'esp.copa_del_rey', name: 'Copa del Rey', lang: 'es' },
  { slug: 'esp.super_cup', name: 'Supercopa de España', lang: 'es' },
  { slug: 'ger.dfb_pokal', name: 'DFB-Pokal', lang: 'de' },
  { slug: 'fra.coupe_de_france', name: 'Coupe de France', lang: 'fr' },
];

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);

export function parseOdds(list) {
  const o = (list ?? []).find((x) => x && (x.moneyline || x.homeTeamOdds));
  if (!o) return null;
  const at = (when) => ({
    home: toDecimal(o.moneyline?.home?.[when]?.odds),
    draw: toDecimal(o.moneyline?.draw?.[when]?.odds),
    away: toDecimal(o.moneyline?.away?.[when]?.odds),
  });
  const full = (x) => x.home && x.draw && x.away;
  let now = at('close');
  if (!full(now)) {
    now = {
      home: toDecimal(o.homeTeamOdds?.moneyLine), draw: toDecimal(o.drawOdds?.moneyLine), away: toDecimal(o.awayTeamOdds?.moneyLine),
    };
  }
  if (!full(now)) return null;
  const open = at('open');
  const line = num(String(o.total?.over?.close?.line ?? '').replace(/^[ou]/i, '')) ?? num(o.overUnder);
  const over = toDecimal(o.total?.over?.close?.odds ?? o.overOdds);
  const under = toDecimal(o.total?.under?.close?.odds ?? o.underOdds);
  return {
    provider: o.provider?.displayName ?? o.provider?.name ?? 'bookmaker',
    now, open: full(open) ? open : null,
    total: line && over && under ? { line, over, under } : null,
  };
}

export function parseEvent(e, slug) {
  const c = e.competitions?.[0];
  const home = c?.competitors?.find((x) => x.homeAway === 'home');
  const away = c?.competitors?.find((x) => x.homeAway === 'away');
  if (!home?.team || !away?.team) return null;
  const type = e.status?.type ?? c.status?.type ?? {};
  const team = (x) => ({
    id: String(x.team.id), name: x.team.displayName === 'Internazionale' ? 'Inter' : x.team.shortDisplayName || x.team.displayName, fullName: x.team.displayName,
    logo: x.team.logo ?? null, score: type.state === 'pre' ? null : num(x.score),
  });
  return {
    id: String(e.id), slug, date: Date.parse(e.date), timeKnown: c.timeValid !== false,
    state: type.state ?? 'pre',
    // Only a normal full-time result can be compared with a 90-minute prediction.
    fullTime: type.name === 'STATUS_FULL_TIME',
    off: /POSTPONED|CANCELED|CANCELLED|ABANDONED|SUSPENDED/.test(type.name ?? ''),
    status: type.shortDetail ?? type.detail ?? '',
    home: team(home), away: team(away),
    neutral: Boolean(c.neutralSite), venue: c.venue?.fullName ?? null,
    odds: type.state === 'pre' ? parseOdds(c.odds) : null, // later odds are in-play and mean something else
  };
}

const STATS = {
  possessionPct: 'possession', totalShots: 'shots', shotsOnTarget: 'onTarget', wonCorners: 'corners',
  foulsCommitted: 'fouls', yellowCards: 'yellow', passPct: 'passAccuracy',
};

/** Keeps only what we use from a very large match report. */
export function parseReport(s) {
  const c = s?.header?.competitions?.[0];
  if (!c) return null;
  const teams = {};
  for (const x of c.competitors ?? []) {
    const id = String(x.team?.id ?? x.id);
    const roster = s.rosters?.find((r) => String(r.team?.id) === id);
    const player = (p) => ({ id: String(p.athlete?.id), name: p.athlete?.displayName ?? '', pos: p.position?.abbreviation ?? '' });
    const players = (roster?.roster ?? []).filter((p) => p.athlete?.id);
    const box = s.boxscore?.teams?.find((t) => String(t.team?.id) === id)?.statistics ?? [];
    const stats = {};
    for (const b of box) if (STATS[b.name]) stats[STATS[b.name]] = num(b.displayValue);
    teams[id] = {
      name: x.team?.displayName ?? '', side: x.homeAway, score: num(x.score), formation: roster?.formation ?? null,
      xi: players.filter((p) => p.starter).map(player),
      bench: players.filter((p) => !p.starter).map(player),
      red: players.filter((p) => p.stats?.some((v) => v.name === 'redCards' && v.value > 0)).map((p) => String(p.athlete.id)),
      goals: Object.fromEntries(players.flatMap((p) => {
        const g = p.stats?.find((v) => v.name === 'totalGoals')?.value;
        return g > 0 ? [[p.athlete.displayName, g]] : [];
      })),
      stats,
    };
  }
  return {
    id: String(s.header.id), date: Date.parse(c.date), slug: s.header.league?.slug ?? '',
    competition: s.header.league?.name ?? '', done: c.status?.type?.state === 'post', teams,
  };
}

const clubName = (n) => (n === 'Internazionale' ? 'Inter' : n ?? '');

export function parsePreview(s) {
  const recent = {};
  for (const t of s?.lastFiveGames ?? []) {
    recent[String(t.team.id)] = (t.events ?? []).map((e) => ({
      id: String(e.id), date: Date.parse(e.gameDate), competition: e.leagueAbbreviation ?? '',
      home: String(e.homeTeamId) === String(t.team.id), opponent: clubName(e.opponent?.displayName),
      homeScore: num(e.homeTeamScore), awayScore: num(e.awayTeamScore), result: e.gameResult ?? '',
    })).sort((a, b) => a.date - b.date);
  }
  const h2h = (s?.seasonseries ?? []).filter((x) => x.type === 'head-to-head').flatMap((x) => x.events ?? [])
    .map((e) => {
      const side = (w) => e.competitors?.find((c) => c.homeAway === w);
      return {
        date: Date.parse(e.date), homeId: String(side('home')?.team?.id), home: clubName(side('home')?.team?.displayName),
        away: clubName(side('away')?.team?.displayName), homeScore: num(side('home')?.score), awayScore: num(side('away')?.score),
        done: e.statusType?.completed !== false,
      };
    })
    .filter((e) => e.done && e.homeScore !== null && e.awayScore !== null)
    .sort((a, b) => b.date - a.date);
  return { recent, h2h, books: parseBooks(s?.odds) };
}

/** Every bookmaker listed for a match. Some give American odds, others decimal. */
export function parseBooks(list) {
  const out = [];
  for (const o of list ?? []) {
    const name = (o?.provider?.name ?? '').replace(/^bet\s*365$/i, 'Bet365');
    if (!name || /live|in.?play/i.test(name)) continue;
    const parsed = parseOdds([o]);
    const dec = { home: num(o.homeTeamOdds?.odds?.value), draw: num(o.drawOdds?.value), away: num(o.awayTeamOdds?.odds?.value) };
    const odds = parsed?.now ?? (dec.home > 1 && dec.draw > 1 && dec.away > 1 ? dec : null);
    if (odds && !out.some((b) => b.name === name)) out.push({ name, odds, total: parsed?.total ?? null });
  }
  return out;
}

export function parseStandings(j) {
  const out = {};
  for (const g of j?.children ?? []) {
    for (const e of g.standings?.entries ?? []) {
      const v = (name) => e.stats?.find((x) => x.name === name)?.value ?? null;
      out[String(e.team?.id)] = {
        rank: v('rank'), of: g.standings.entries.length, points: v('points'), played: v('gamesPlayed'),
        wins: v('wins'), draws: v('ties'), losses: v('losses'), scored: v('pointsFor'), conceded: v('pointsAgainst'),
      };
    }
  }
  return out;
}

const yyyymm = (t) => new Date(t).toISOString().slice(0, 7).replace('-', '');
const yyyymmdd = (t) => new Date(t).toISOString().slice(0, 10).replaceAll('-', '');

/** The closer to kick-off, the fresher the odds and line-ups need to be. */
const previewAge = (untilKickoff) => (untilKickoff < 3 * 60 * MIN ? 2 : untilKickoff < 48 * 60 * MIN ? 30 : 180) * MIN;

export function createEspn({ dataDir, get = getJson }) {
  const cache = new Cache();
  const reportDir = join(dataDir, 'matches');

  const board = (slug, dates, ttl) =>
    cache.get(`board:${slug}:${dates}`, ttl, async () => {
      const j = await get(`${SITE}/${slug}/scoreboard?dates=${dates}&limit=300`);
      return (j?.events ?? []).map((e) => parseEvent(e, slug)).filter((e) => e && Number.isFinite(e.date));
    });

  return {
    /** All matches of a competition between two times. */
    async fixtures(slug, from, to) {
      const months = [];
      for (let t = from - 864e5; ; t += 864e5) { const m = yyyymm(Math.min(t, to)); if (!months.includes(m)) months.push(m); if (t >= to) break; }
      const lists = await Promise.all(months.map((m) => board(slug, m, 12 * MIN)));
      const seen = new Map(lists.flat().map((e) => [e.id, e]));
      return [...seen.values()].filter((e) => e.date >= from && e.date <= to);
    },
    /** The freshest copy of one day's matches, for games about to start. */
    today: (slug, date) => board(slug, yyyymmdd(date), 2 * MIN),

    /** Form, past meetings and (about an hour before kick-off) official line-ups. */
    preview: (id, kickoff) =>
      cache.get(`preview:${id}`, previewAge(kickoff - Date.now()), async () => {
        const s = await get(`${SITE}/all/summary?event=${id}`);
        if (!s) return null;
        return { ...parsePreview(s), report: parseReport(s) };
      }),

    /** A finished match. These never change, so they are kept on disk. */
    report: (id) =>
      cache.get(`report:${id}`, 24 * 60 * MIN, async () => {
        if (!/^\d+$/.test(id)) return null;
        const file = join(reportDir, `${id}.json`);
        try { return JSON.parse(await readFile(file, 'utf8')); } catch { /* not saved yet */ }
        const r = parseReport(await get(`${SITE}/all/summary?event=${id}`));
        if (r?.done && Date.now() - r.date > 6 * 60 * MIN) {
          try { await mkdir(reportDir, { recursive: true }); await writeFile(file, JSON.stringify(r)); } catch { /* only a cache */ }
        }
        return r;
      }),

    standings: (slug) =>
      cache.get(`table:${slug}`, 60 * MIN, async () =>
        parseStandings(await get(`https://site.api.espn.com/apis/v2/sports/soccer/${slug}/standings`))),

    teams: (slug) =>
      cache.get(`teams:${slug}`, 24 * 60 * MIN, async () => {
        const j = await get(`${SITE}/${slug}/teams`);
        return (j?.sports?.[0]?.leagues?.[0]?.teams ?? []).map(({ team }) => ({ id: String(team.id), name: team.displayName }));
      }),
  };
}
