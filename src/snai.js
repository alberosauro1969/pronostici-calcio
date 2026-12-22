// Snai's odds, through OddsPapi (snai.it itself refuses automated visits).
// Needs a free key: in the ODDSPAPI_KEY variable or in data/oddspapi-key.txt.
// The free plan allows 250 requests a month, so everything here is about using few of them.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getJson } from './http.js';
import { findTeam } from './teams.js';

const API = 'https://api.oddspapi.io/v4';
const BOOK = 'snai.it';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SOCCER = 10;

// Country (empty for UEFA) and name of each competition, as plain words.
const TOURNAMENTS = {
  'ita.1': ['italy', /^serie a$/], 'ita.2': ['italy', /^serie b$/], 'ita.coppa_italia': ['italy', /^coppa italia$/], 'ita.super_cup': ['italy', /^super ?coppa( italiana)?$/],
  'uefa.champions': ['', /^uefa champions league$/], 'uefa.europa': ['', /^uefa europa league$/], 'uefa.europa.conf': ['', /^uefa (europa )?conference league$/],
  'eng.1': ['england', /^premier league$/], 'eng.2': ['england', /^championship$/], 'eng.fa': ['england', /^fa cup$/], 'eng.league_cup': ['england', /^(efl|league|carabao) cup$/],
  'esp.1': ['spain', /^la ?liga$/], 'esp.copa_del_rey': ['spain', /^copa del rey$/], 'esp.super_cup': ['spain', /^super ?copa( de espana)?$/],
  'ger.1': ['germany', /^bundesliga$/], 'ger.dfb_pokal': ['germany', /^dfb pokal$/], 'fra.1': ['france', /^ligue 1$/], 'fra.coupe_de_france': ['france', /^coupe de france$/],
  'ned.1': ['netherlands', /^eredivisie$/], 'por.1': ['portugal', /^(liga portugal|primeira liga)( betclic)?$/],
};
const words = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function parseTournaments(list) {
  const out = {};
  for (const [slug, [country, name]] of Object.entries(TOURNAMENTS)) {
    const t = (list ?? []).find((x) => name.test(words(x.tournamentName)) && (!country || words(x.categoryName) === country));
    if (t) out[slug] = t.tournamentId;
  }
  return out;
}

/** "market/outcome" id -> our name for the bet. */
export function parseMarkets(list) {
  const out = { '101/101': '1', '101/102': 'X', '101/103': '2', '104/104': 'GG', '104/105': 'NG' };
  for (const m of list ?? []) {
    if (m.sportId !== SOCCER || m.playerProp || m.period !== 'fulltime') continue;
    const type = words(m.marketType).replaceAll(' ', '');
    for (const o of m.outcomes ?? []) {
      const n = words(o.outcomeName).replaceAll(' ', '');
      const id = `${m.marketId}/${o.outcomeId}`;
      if (type === 'totals' && [1.5, 2.5, 3.5].includes(m.handicap) && (n === 'over' || n === 'under')) out[id] = `${n === 'over' ? 'O' : 'U'}${m.handicap}`;
      if (type === 'doublechance') { const k = { '1x': '1X', x2: 'X2', '2x': 'X2', 12: '12' }[n]; if (k) out[id] = k; }
    }
  }
  return out;
}

export function parsePrices(fixture, markets) {
  const book = fixture.bookmakerOdds?.[BOOK];
  const prices = {};
  if (!book || book.suspended) return prices;
  for (const [mid, m] of Object.entries(book.markets ?? {})) {
    if (m.marketActive === false) continue;
    for (const [oid, o] of Object.entries(m.outcomes ?? {})) {
      const x = o.players?.['0'];
      const key = markets[`${mid}/${oid}`];
      if (key && x && x.active !== false && x.price > 1) prices[key] = x.price;
    }
  }
  return prices;
}

export async function readKey(dataDir) {
  if (process.env.ODDSPAPI_KEY) return process.env.ODDSPAPI_KEY.trim();
  try { return (await readFile(join(dataDir, 'oddspapi-key.txt'), 'utf8')).replace(/^\uFEFF/, '').trim() || null; } catch { return null; }
}

export function createSnai({ dataDir, get = getJson, key = () => readKey(dataDir) }) {
  const file = join(dataDir, 'snai.json');
  let state = { tried: 0, wait: 0, infoAt: 0, namesAt: 0, tournaments: {}, markets: {}, names: {}, fixtures: [] };
  let problem = null;
  let running = null;

  const save = async () => {
    await mkdir(dataDir, { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(state));
    await rename(`${file}.tmp`, file);
  };

  async function update(matches, now) {
    const k = await key();
    if (!k) { problem = null; return; }
    if (now - state.tried < state.wait) return;
    // A failed request also counts towards the limit, so never repeat one straight away.
    const call = (path, query = {}) => get(`${API}/${path}?${new URLSearchParams({ ...query, apiKey: k })}`, { tries: 1 });
    state.tried = now;
    state.wait = 3 * HOUR;
    try {
      const account = await call('account'); // free of charge
      const plan = (account?.subscriptions ?? []).find((s) => s.is_active !== false);
      if (!plan) throw new Error('the OddsPapi key has no active plan');
      if (plan.bookmakers && Object.keys(plan.bookmakers).length && !plan.bookmakers[BOOK]) throw new Error('the OddsPapi plan does not include Snai');
      const left = plan.request_limit - plan.request_count;
      if (left < 6) throw new Error('the free monthly requests are used up');

      if (now - state.infoAt > 30 * DAY) {
        const tournaments = parseTournaments(await call('tournaments', { sportId: SOCCER }));
        state.markets = parseMarkets(await call('markets', { language: 'en' }));
        state.tournaments = tournaments;
        state.infoAt = now;
      }
      const soon = matches.filter((m) => m.state === 'pre' && !m.off && m.date > now && m.date < now + 5 * DAY).map((m) => m.slug);
      const ids = Object.keys(TOURNAMENTS).filter((s) => soon.includes(s) && state.tournaments[s]).map((s) => state.tournaments[s]);
      const groups = [];
      for (let i = 0; i < ids.length && groups.length < 3; i += 5) groups.push(ids.slice(i, i + 5));
      const fetched = [];
      for (const g of groups) {
        if (fetched.length) await new Promise((r) => setTimeout(r, 700)); // their limit is one every half second
        const answer = await call('odds-by-tournaments', { tournamentIds: g.join(','), bookmaker: BOOK });
        fetched.push(...(Array.isArray(answer) ? answer : answer?.fixtureId ? [answer] : []));
      }
      const unknown = fetched.some((f) => !state.names[f.participant1Id] || !state.names[f.participant2Id]);
      if (unknown && now - state.namesAt > 3 * DAY) {
        const all = await call('participants', { sportId: SOCCER });
        for (const f of fetched) for (const id of [f.participant1Id, f.participant2Id]) if (all?.[id]) state.names[id] = all[id];
        state.namesAt = now;
      }
      const asked = new Set(groups.flat());
      state.fixtures = [
        ...state.fixtures.filter((f) => !asked.has(f.tournament) && f.date > now),
        ...fetched.map((f) => ({
          tournament: f.tournamentId, date: Date.parse(f.startTime), home: state.names[f.participant1Id] ?? '', away: state.names[f.participant2Id] ?? '',
          prices: parsePrices(f, state.markets), at: now,
        })).filter((f) => f.date > now && Object.keys(f.prices).length),
      ];
      state.wait = Math.max(1, groups.length) * 4 * HOUR; // at most about 190 requests a month
      problem = null;
    } catch (e) {
      problem = e.message;
    }
    await save().catch(() => {});
  }

  return {
    async load() { try { state = { ...state, ...JSON.parse(await readFile(file, 'utf8')) }; } catch { /* first run */ } },
    refresh: (matches, now = Date.now()) => (running ??= update(matches, now).finally(() => { running = null; })),
    get problem() { return problem; },

    /** Snai's prices for a match, or null. A team plays once at a given time, so one clear name is enough. */
    find(m) {
      const near = state.fixtures.filter((f) => f.tournament === state.tournaments[m.slug] && Math.abs(f.date - m.date) < 3 * HOUR);
      const side = (team, which) => {
        const names = near.map((f) => f[which]).filter(Boolean);
        for (const n of [team.fullName, team.name]) {
          const got = [...new Set(findTeam(n ?? '', names).matches)];
          if (got.length === 1) return near.filter((f) => f[which] === got[0]);
        }
        return [];
      };
      const h = side(m.home, 'home');
      const a = side(m.away, 'away');
      const both = h.filter((f) => a.includes(f));
      const hit = both.length ? both : h.length && a.length ? [] : [...h, ...a]; // the two sides must not disagree
      return hit.length === 1 ? hit[0] : null;
    },
  };
}

/** Snai's prices in the shape used for every other bookmaker, or null. */
export function asBook(fixture) {
  const p = fixture?.prices;
  if (!p?.['1'] || !p.X || !p['2']) return null;
  return { name: 'Snai', odds: { home: p['1'], draw: p.X, away: p['2'] }, total: p['O2.5'] && p['U2.5'] ? { line: 2.5, over: p['O2.5'], under: p['U2.5'] } : null };
}
