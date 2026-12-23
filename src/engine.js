// Brings everything together: fixtures, odds, statistics, news and the final prediction.

import { join } from 'node:path';
import { aspects, assess, expectCounts, rankings, rate, rateCounts, verdict } from './assess.js';
import { absences, reasons, recentStats, restDays, seasonStats, squadOf, topScorers } from './analysis.js';
import { LEAGUES, loadFixtures, loadMatches, normalise, seasonStart } from './data.js';
import { COMPETITIONS, createEspn } from './espn.js';
import { Cache } from './http.js';
import { createNews, rankNews } from './news.js';
import { bestBets, describe, evaluate, playerForm } from './picks.js';
import { asBook, createSnai } from './snai.js';
import { predictionFrom, slim } from './choice.js';
import { margin, movement } from './odds.js';
import { InputError, Settings, parseManual } from './settings.js';
import { findTeam } from './teams.js';
import { Tracker } from './track.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const AHEAD = 14 * DAY;
const NEXT_AHEAD = 60 * DAY; // some competitions pause for weeks, so look further for their next round
const BET_AHEAD = 4 * DAY; // player bets are published a few days before the match
const BET_MATCHES = 60;
export const BOOKMAKERS = ['Bet365', 'DraftKings']; // the ones always listed
const LISTED = COMPETITIONS.filter((c) => !c.hidden);
const COMP = Object.fromEntries(COMPETITIONS.map((c) => [c.slug, c]));
const LANG = Object.fromEntries(COMPETITIONS.filter((c) => c.csv).map((c) => [c.csv, c.lang]));

export function createEngine({
  dataDir, espn = createEspn({ dataDir }), news = createNews(), matches = loadMatches, fixtures = loadFixtures,
  snai = createSnai({ dataDir }),
}) {
  const cache = new Cache();
  const settings = new Settings(join(dataDir, 'settings.json'));
  const tracker = new Tracker(join(dataDir, 'predictions.json'));
  const previews = new Map(); // latest preview per match, so the list can use its bookmakers
  const extras = new Map(); // DraftKings' other bets and the players' form, per match
  const doubts = new Map(); // names of players who may not play, per match
  let lastUpdate = null;

  const league = (code) =>
    cache.get(`league:${code}`, 3 * HOUR, async () => {
      const y = seasonStart(new Date());
      const all = await matches(code, [y - 2, y - 1, y]);
      if (!all.length) return null;
      const latest = Math.max(...all.map((m) => m.season));
      const season = all.filter((m) => m.season === latest);
      const teams = [...new Set(season.flatMap((m) => [m.home, m.away]))];
      const ratings = all.length >= 30 ? rate(all, { topTier: LEAGUES[code].topTier }) : null;
      const counts = rateCounts(all, { topTier: LEAGUES[code].topTier });
      return { code, season, teams, ratings, counts, ranks: rankings({ season, teams, ratings }) };
    });

  /** ESPN team id -> league and name in the results feed. */
  const teamIndex = () =>
    cache.get('teams', 6 * HOUR, async () => {
      const index = new Map();
      const parts = await Promise.allSettled(COMPETITIONS.filter((c) => c.csv).map(async (c) => {
        const [l, list] = await Promise.all([league(c.csv), espn.teams(c.slug)]);
        if (!l) return;
        for (const t of list) {
          const f = findTeam(t.name, l.teams);
          if (f.matches.length === 1) index.set(t.id, { league: c.csv, team: f.matches[0] });
        }
      }));
      if (!index.size) throw parts.find((p) => p.status === 'rejected')?.reason ?? new Error('no team data');
      return index;
    });

  const snapshots = () =>
    cache.get('fixtures', HOUR, async () => new Map((await fixtures()).map((f) => [`${f.league}|${f.home}|${f.away}`, f])));

  const soft = async (promise, fallback) => { try { return await promise; } catch { return fallback; } };

  function booksFor(m, index, snaps) {
    const books = [];
    const add = (b, live) => { if (!books.some((x) => x.name === b.name)) books.push({ ...b, live }); };
    const preview = previews.get(m.id);
    if (m.odds) add({ name: m.odds.provider, odds: m.odds.now, total: m.odds.total }, true);
    for (const b of preview?.books ?? []) add(b, true);
    const h = index.get(m.home.id);
    const a = index.get(m.away.id);
    // Twice-weekly prices: only when nobody has a current one.
    if (!books.length && h && a && h.league === a.league && h.league === COMP[m.slug].csv) {
      const f = snaps.get(`${h.league}|${h.team}|${a.team}`);
      if (f && Math.abs(f.date - m.date) < 2 * DAY) for (const b of f.books) add(b, false);
    }
    const s = asBook(snai.find(m));
    if (s) add(s, false);
    return books;
  }

  async function modelView(m, index) {
    const h = index.get(m.home.id);
    const a = index.get(m.away.id);
    if (!h || !a || h.league !== a.league) return null;
    const l = await soft(league(h.league), null);
    return l?.ratings ? assess(l.ratings, h.team, a.team, { neutral: m.neutral }) : null;
  }

  async function countsView(m, index) {
    const [h, a] = [index.get(m.home.id), index.get(m.away.id)];
    const l = h && a && h.league === a.league ? await soft(league(h.league), null) : null;
    return l ? expectCounts(l.counts, h.team, a.team, { neutral: m.neutral }) : null;
  }

  async function predictMatch(m, index, snaps) {
    const books = booksFor(m, index, snaps);
    const model = await modelView(m, index);
    const prediction = predictionFrom(books, model, { manual: settings.manual(m.id), bookmaker: chosen() });
    return { books, model, prediction };
  }

  const chosen = () => (BOOKMAKERS.includes(settings.bookmaker) ? settings.bookmaker : 'auto');

  /** Every price we know for a match, as { key, price, book }. */
  function offersFor(m, books) {
    const out = [];
    const add = (key, price, book) => { if (price > 1) out.push({ key, price, book }); };
    for (const b of books.filter((x) => x.live)) {
      add('1', b.odds.home, b.name); add('X', b.odds.draw, b.name); add('2', b.odds.away, b.name);
      if (b.total?.line % 1 === 0.5) { add(`O${b.total.line}`, b.total.over, b.name); add(`U${b.total.line}`, b.total.under, b.name); }
    }
    const extra = extras.get(m.id);
    const ids = new Map([...(extra?.form ?? [])].map(([id, f]) => [normalise(f.name), id]));
    for (const b of previews.get(m.id)?.books ?? []) {
      for (const x of b.bets ?? []) add(x.key, x.price, b.name);
      for (const x of b.scorers ?? []) if (ids.has(normalise(x.player))) add(`P:goals:1:${ids.get(normalise(x.player))}`, x.price, b.name);
    }
    for (const x of extra?.offers ?? []) add(x.key, x.price, 'DraftKings');
    for (const [key, price] of Object.entries(snai.find(m)?.prices ?? {})) add(key, price, 'Snai');
    return out;
  }

  /** The bets worth showing for one match. Always uses all bookmakers, whichever one is chosen on the page. */
  async function betsFor(m, index, books, model) {
    const { form = new Map() } = extras.get(m.id) ?? {};
    const teams = previews.get(m.id)?.report?.teams;
    const skip = (x) => {
      const xi = teams?.[x.teamId]?.xi ?? [];
      return xi.length === 11 ? !xi.some((p) => p.name === x.name) : doubts.get(m.id)?.has(x.name);
    };
    const { bets, single, compared } = evaluate(offersFor(m, books), predictionFrom(books, model, {}), { form, skip, model });
    const stats = bets.length || single ? await statsFor(m, index) : {};
    return { bets: bets.map((b) => describe(b, m, stats)), single: single && describe(single, m, stats), compared };
  }

  const publicMatch = (m) => ({
    id: m.id, slug: m.slug, competition: COMP[m.slug].name, date: m.date, timeKnown: m.timeKnown, state: m.state, off: m.off,
    status: m.status, home: m.home, away: m.away, venue: m.venue, neutral: m.neutral,
  });

  /** Once a match has started we show the prediction saved before kick-off, unchanged. */
  const saved = (id) => {
    const x = tracker.get(id);
    return x && { pHome: x.p[0], pDraw: x.p[1], pAway: x.p[2], over25: x.over25, btts: x.btts, score: x.score, source: x.source, label: 'Saved before kick-off', missing: null };
  };

  /** The next two weeks or, for a competition on a long break, its next round. */
  const nextRound = (list, to) => {
    const near = list.filter((m) => m.date <= to);
    if (near.some((m) => m.state === 'pre')) return near;
    const first = Math.min(...list.filter((m) => m.date > to).map((m) => m.date));
    return list.filter((m) => m.date <= to || m.date < first + 3 * DAY);
  };

  /** This season's figures for both teams, to put a pick in context. */
  async function statsFor(m, index) {
    const of = async (t, side) => {
      const ref = index.get(t.id);
      const l = ref && await soft(league(ref.league), null);
      return l ? [seasonStats(l.season, ref.team), seasonStats(l.season, ref.team, side)] : [null, null];
    };
    const [[home, homeVenue], [away, awayVenue]] = await Promise.all([of(m.home, 'home'), of(m.away, 'away')]);
    return { home, away, homeVenue, awayVenue };
  }

  async function allMatches() {
    const from = Math.min(new Date().setHours(0, 0, 0, 0), Date.now() - 3 * HOUR); // keeps late games on after midnight
    const to = Date.now() + AHEAD;
    const problems = [];
    const lists = await Promise.all(LISTED.map(async (c) => {
      let list;
      try { list = await espn.fixtures(c.slug, from, c.next ? Date.now() + NEXT_AHEAD : to); if (c.next) list = nextRound(list, to); } catch (e) { problems.push(`${c.name}: ${e.message}`); return []; }
      // Games in progress or starting soon get fresher data.
      const now = Date.now();
      const urgent = list.filter((m) => m.date < now + 3 * HOUR && m.date > now - 4 * HOUR);
      const days = [...new Map(urgent.map((m) => [new Date(m.date).toISOString().slice(0, 10), m.date])).values()];
      const fresh = (await Promise.all(days.map((d) => soft(espn.today(c.slug, d), [])))).flat();
      const byId = new Map(fresh.map((m) => [m.id, m]));
      return list.map((m) => byId.get(m.id) ?? m);
    }));
    if (problems.length === LISTED.length) throw new Error(`No match data: ${problems[0]}`);
    return { list: lists.flat(), problems };
  }

  const context = () => Promise.all([soft(teamIndex(), new Map()), soft(snapshots(), new Map())]);

  /** `withBooks` adds each match's odds, so the website can switch bookmaker in the browser. */
  async function list({ withBooks = false } = {}) {
    const [{ list: all, problems }, [index, snaps]] = await Promise.all([allMatches(), context()]);
    const candidates = [];
    let compared = 0;
    const rows = await Promise.all(all.map(async (m) => {
      if (m.state !== 'pre' || m.date <= Date.now()) return { ...publicMatch(m), prediction: saved(m.id), single: tracker.get(m.id)?.single ?? null };
      const { books, model, prediction } = await predictMatch(m, index, snaps);
      if (prediction) tracker.record(m, prediction);
      let single = null;
      if (!m.off) {
        const found = await betsFor(m, index, books, model);
        single = found.single;
        if (single) tracker.recordSingle(single);
        if (m.date < Date.now() + 7 * DAY) { candidates.push(...found.bets); compared += found.compared; }
      }
      return { ...publicMatch(m), prediction: slim(prediction), single, ...(withBooks && { books }) };
    }));
    const picks = bestBets(candidates);
    tracker.recordBets(Object.values(picks).flatMap((x) => [...x.top, ...x.players]));
    tracker.save();
    const order = Object.fromEntries(COMPETITIONS.map((c, i) => [c.slug, i]));
    rows.sort((a, b) => a.date - b.date || order[a.slug] - order[b.slug]);
    return {
      matches: rows, picks: { ...picks, compared }, problems: snai.problem ? [...problems, `Snai odds: ${snai.problem}`] : problems, accuracy: tracker.summary(), updated: lastUpdate ?? Date.now(),
      settings: { bookmaker: chosen(), bookmakers: BOOKMAKERS },
    };
  }

  async function detail(slug, id) {
    if (!COMP[slug] || !/^\d+$/.test(id)) return null;
    const { list: all } = await allMatches();
    const m = all.find((x) => x.id === id && x.slug === slug);
    if (!m) return null;
    const problems = [];
    const tryTo = async (what, promise, fallback) => {
      try { return await promise; } catch (e) { problems.push(`${what} could not be loaded (${e.message})`); return fallback; }
    };

    const [[index, snaps], preview, table] = await Promise.all([
      context(),
      tryTo('Form and line-ups', espn.preview(id, m.date), null),
      COMP[slug].csv ? tryTo('The league table', espn.standings(slug), {}) : {},
    ]);
    if (preview) previews.set(id, preview);
    const started = m.state !== 'pre' || m.date <= Date.now();
    const { books, model, prediction } = await predictMatch(m, index, snaps);
    if (prediction && !started) { tracker.record(m, prediction); tracker.save(); }

    const official = slug === 'eng.1' || [m.home, m.away].some((t) => index.get(t.id)?.league === 'E0')
      ? await tryTo('Official injury notes', news.premierLeague(), {}) : {};

    const lineupOf = (t) => {
      const x = preview?.report?.teams[t.id];
      return x?.xi.length === 11 ? { formation: x.formation, xi: x.xi, bench: x.bench } : null;
    };
    const lineups = { home: lineupOf(m.home), away: lineupOf(m.away) };

    const side = async (t, which) => {
      const recent = (preview?.recent[t.id] ?? []).filter((r) => r.id !== id && r.date < m.date);
      const got = await Promise.allSettled(recent.map((r) => espn.report(r.id)));
      const reports = got.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
      if (recent.length && !reports.length) problems.push(`Recent matches of ${t.name} could not be loaded`);
      const squad = squadOf(reports, t.id);
      const ref = index.get(t.id);
      const l = ref ? await soft(league(ref.league), null) : null;
      const lang = LANG[ref?.league] ?? COMP[slug].lang ?? 'en';
      const headlines = await tryTo(`News about ${t.name}`, news.team(t, squad, lang, reports.at(-1)?.date ?? 0), []);
      const club = ref?.league === 'E0' && l
        ? Object.keys(official).find((n) => findTeam(n, l.teams).matches[0] === ref.team) : null;
      return {
        recent, rest: restDays(m.date, recent),
        season: l && seasonStats(l.season, ref.team), venue: l && !m.neutral ? seasonStats(l.season, ref.team, which) : null,
        league: ref ? LEAGUES[ref.league].name : null, team: ref?.team ?? null, ranks: l?.ranks ?? null, last: recentStats(reports, t.id), scorers: topScorers(reports, t.id),
        table: table[t.id] ?? null, news: headlines, lineup: lineups[which],
        absences: absences({
          teamId: t.id, slug, kickoff: m.date, squad, reports, lineup: lineups[which], official: club ? official[club] : [], news: headlines,
        }),
      };
    };
    const [home, away] = await Promise.all([side(m.home, 'home'), side(m.away, 'away')]);

    doubts.set(id, new Set([home, away].flatMap((t) => t.absences.map((a) => a.name))));

    // Headlines found for both teams are about the match itself.
    const both = new Set(home.news.map((n) => n.title).filter((t) => away.news.some((n) => n.title === t)));
    const matchNews = rankNews(home.news.filter((n) => both.has(n.title))).slice(0, 8);
    for (const t of [home, away]) t.news = rankNews(t.news.filter((n) => !both.has(n.title))).slice(0, 8);

    const move = !started && m.odds ? movement(m.odds) : null;
    const h2h = (preview?.h2h ?? []).filter((g) => g.date < m.date).slice(0, 5);
    const shown = started ? null : prediction;
    const compared = aspects({ match: m, home, away, h2h });
    for (const t of [home, away]) { delete t.ranks; delete t.team; }
    return {
      ...publicMatch(m), started, prediction: started ? saved(id) : prediction, model: started ? null : model,
      movement: move && { ...move, provider: m.odds.provider },
      books: started ? [] : books.map((b) => ({ ...b, margin: margin(b.odds) })),
      manual: settings.manual(id), matchNews, h2h, homeTeam: home, awayTeam: away,
      counts: started ? null : await countsView(m, index),
      aspects: compared, verdict: verdict(m, compared, started ? null : model),
      reasons: reasons({ match: m, movement: move, prediction: shown }),
      problems, updated: Date.now(),
    };
  }

  /** Runs every two minutes: refreshes odds, saves predictions before kick-off, checks results. */
  async function tick() {
    const { list: all } = await allMatches();
    await snai.refresh(all);
    const now = Date.now();
    const soon = all.filter((m) => m.state === 'pre' && !m.off && m.date > now && m.date < now + 7 * DAY);
    await Promise.all(soon.map(async (m) => {
      const p = await soft(espn.preview(m.id, m.date), null);
      if (p) previews.set(m.id, p);
    }));
    for (const known of [previews, extras, doubts]) for (const id of known.keys()) if (!all.some((m) => m.id === id)) known.delete(id);
    await Promise.all(soon.filter((m) => m.date < now + BET_AHEAD).sort((a, b) => a.date - b.date).slice(0, BET_MATCHES).map(async (m) => {
      const offers = await soft(espn.props(m), null);
      if (!offers) return;
      const form = new Map();
      if (offers.some((o) => o.key.startsWith('P:'))) {
        await Promise.all([m.home.id, m.away.id].map(async (team) => {
          const recent = (previews.get(m.id)?.recent[team] ?? []).filter((r) => r.id !== m.id && r.date < m.date);
          const reports = (await Promise.all(recent.map((r) => soft(espn.report(r.id), null)))).filter(Boolean);
          for (const [id, f] of playerForm(reports, team)) form.set(id, f);
        }));
      }
      extras.set(m.id, { offers, form });
    }));
    for (const x of tracker.pending(now - 105 * 60_000).slice(0, 40)) {
      const day = COMP[x.slug] ? await soft(espn.today(x.slug, x.date), []) : [];
      const m = day.find((y) => y.id === x.id);
      if (!m) continue;
      if (!tracker.needsReport(m.id)) { tracker.settle(m); continue; }
      // Player figures are complete a little after the final whistle.
      const report = now - m.date > 2.5 * HOUR ? await soft(espn.report(m.id), null) : null;
      if (report || now - m.date > 2 * DAY) tracker.settle(m, report);
    }
    await list(); // records the current predictions
    lastUpdate = Date.now();
  }

  return {
    async start() { await Promise.all([settings.load(), tracker.load(), snai.load()]); },
    list, detail, tick,
    async setBookmaker(name) {
      if (name !== 'auto' && !BOOKMAKERS.includes(name)) throw new InputError('Unknown bookmaker.');
      await settings.setBookmaker(name);
    },
    async setManual(id, body) {
      const m = (await allMatches()).list.find((x) => x.id === id);
      if (!m) throw new InputError('That match is no longer listed.');
      if (m.state !== 'pre' || m.date <= Date.now()) throw new InputError('This match has already started.');
      await settings.setManual(id, body ? parseManual(body) : null, m.date);
    },
    flush: () => tracker.save(),
  };
}
