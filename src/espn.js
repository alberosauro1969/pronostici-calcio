// Fixtures, live odds, line-ups and match statistics from ESPN's public feed.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Cache, getJson } from './http.js';
import { toDecimal } from './odds.js';
import { PLAYER_STATS } from './picks.js';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const MIN = 60_000;

// `csv` is the league's code in the results feed; `lang` picks the language of the news search.
// `next`: during a long break, show the next round. `hidden`: not listed, only used for the figures of its clubs in cups.
export const COMPETITIONS = [
  { slug: 'ita.1', name: 'Serie A', csv: 'I1', lang: 'it' },
  { slug: 'ita.super_cup', name: 'Supercoppa Italiana', lang: 'it' },
  { slug: 'ita.coppa_italia', name: 'Coppa Italia', lang: 'it', next: true },
  { slug: 'uefa.champions', name: 'Champions League', next: true },
  { slug: 'uefa.europa', name: 'Europa League', next: true },
  { slug: 'uefa.europa.conf', name: 'Conference League', next: true },
  { slug: 'eng.1', name: 'Premier League', csv: 'E0', lang: 'en' },
  { slug: 'esp.1', name: 'La Liga', csv: 'SP1', lang: 'es' },
  { slug: 'ger.1', name: 'Bundesliga', csv: 'D1', lang: 'de', next: true },
  { slug: 'fra.1', name: 'Ligue 1', csv: 'F1', lang: 'fr' },
  { slug: 'ita.2', name: 'Serie B', csv: 'I2', lang: 'it' },
  { slug: 'eng.2', name: 'Championship', csv: 'E1', lang: 'en', hidden: true },
  { slug: 'ned.1', name: 'Eredivisie', csv: 'N1', lang: 'nl' },
  { slug: 'por.1', name: 'Primeira Liga', csv: 'P1', lang: 'pt', hidden: true },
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

// What each player did, in the order of PLAYER_STATS.
const PLAYED = { shots: ['totalShots'], onTarget: ['shotsOnTarget'], goals: ['totalGoals'], assists: ['goalAssists'], fouls: ['foulsCommitted'], fouled: ['foulsSuffered'], saves: ['saves'], cards: ['yellowCards', 'redCards'] };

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
    const stat = (p, names) => names.reduce((s, n) => s + (p.stats?.find((v) => v.name === n)?.value ?? 0), 0);
    teams[id] = {
      apps: Object.fromEntries(players.filter((p) => p.starter || p.subbedIn === true || p.subbedIn?.didSub)
        .map((p) => [String(p.athlete.id), [p.athlete.displayName, p.position?.abbreviation ?? '', p.starter ? 1 : 0, ...PLAYER_STATS.map((k) => stat(p, PLAYED[k]))]])),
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

const fraction = (v) => { const [a, b] = String(v ?? '').split('/').map(Number); return a > 0 && b > 0 ? 1 + a / b : null; };

/** Bet365 also lists double chance, the goal line and goalscorers, as fractions like "4/6". */
function extraPrices(b) {
  if (!b) return {};
  const t = (k) => b.teamOdds?.[k]?.value;
  const line = num(t('preMatchOverUnderHandicap'));
  const bets = [['1X', 'preMatchDoubleChanceHomeOrDraw'], ['X2', 'preMatchDoubleChanceDrawOrAway'], ['12', 'preMatchDoubleChanceHomeOrAway'],
    ...(line % 1 === 0.5 ? [[`O${line}`, 'preMatchGoalLineOver'], [`U${line}`, 'preMatchGoalLineUnder']] : [])]
    .flatMap(([key, k]) => { const price = fraction(t(k)); return price ? [{ key, price }] : []; });
  const scorers = (b.playerOdds?.preMatchAnyTimeGoalScorer ?? []).flatMap((x) => { const price = fraction(x.value); return price && x.player ? [{ player: x.player, price }] : []; });
  return { bets, scorers };
}

const PLAYER_TYPES = {
  'Shots Milestones': 'shots', 'Shots on Target Milestones': 'onTarget', 'Anytime Goalscorer': 'goals', 'Assists Milestones': 'assists',
  'Fouls Committed Milestones': 'fouls', 'Fouls Milestones': 'fouled', 'Goalkeeper Saves Milestones': 'saves', 'To Receive a Card': 'cards',
};

/** DraftKings' extra bets on a match, as [{ key, price }] with the keys used in picks.js. */
export function parseProps(items, homeId, awayId) {
  const ref = (r) => /\/(\d+)(?:\?|$)/.exec(r?.$ref ?? '')?.[1] ?? null;
  const out = [];
  const seen = new Set();
  for (const i of items ?? []) {
    const type = i.type?.name;
    const price = num(i.current?.over?.decimal ?? i.current?.over?.value);
    const line = num(i.current?.target?.value);
    const team = ref(i.team);
    if (!(price > 1)) continue;
    // Two-way bets carry no label: the feed lists "yes" or "over" first, then the opposite.
    const id = `${type}|${team}|${line}`;
    const second = seen.has(id);
    seen.add(id);
    const side = team === homeId ? 'H' : team === awayId ? 'A' : null;
    if (PLAYER_TYPES[type]) {
      const player = ref(i.athlete);
      if (player) out.push({ key: `P:${PLAYER_TYPES[type]}:${line ?? 1}:${player}`, price });
    } else if (type === 'Double Chance') { if (side || !team) out.push({ key: side === 'H' ? '1X' : side === 'A' ? 'X2' : '12', price }); }
    else if (type === 'Both Teams To Score') out.push({ key: second ? 'NG' : 'GG', price });
    else if (type === 'Team Total Goals' && side && line % 1 === 0.5) out.push({ key: `${side}${second ? 'U' : 'O'}${line}`, price });
  }
  return out;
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
    if (odds && !out.some((b) => b.name === name)) out.push({ name, odds, total: parsed?.total ?? null, ...extraPrices(o.bettingOdds) });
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

    /** DraftKings' other bets, including those on single players. A large download, so only for matches close by. */
    props: (m) =>
      cache.get(`props:${m.id}`, m.date - Date.now() < 3 * 60 * MIN ? 25 * MIN : 120 * MIN, async () => {
        const url = `https://sports.core.api.espn.com/v2/sports/soccer/leagues/${m.slug}/events/${m.id}/competitions/${m.id}/odds/100/propBets?limit=1000&page=`;
        const first = await get(`${url}1`);
        const items = first?.items ?? [];
        for (let page = 2; page <= Math.min(first?.pageCount ?? 1, 3); page++) items.push(...((await get(`${url}${page}`))?.items ?? []));
        return parseProps(items, m.home.id, m.away.id);
      }),

    /** A finished match. These never change, so they are kept on disk. */
    report: (id) =>
      cache.get(`report:${id}`, 24 * 60 * MIN, async () => {
        if (!/^\d+$/.test(id)) return null;
        const file = join(reportDir, `${id}.json`);
        let old = null;
        try { old = JSON.parse(await readFile(file, 'utf8')); } catch { /* not saved yet */ }
        // Reports saved by older versions have no player figures: fetch those once more.
        if (old && Object.values(old.teams).every((t) => t.apps)) return old;
        let r;
        try { r = parseReport(await get(`${SITE}/all/summary?event=${id}`)); } catch (e) { if (old) return old; throw e; }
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
