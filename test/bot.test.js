import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { aspects, assess, expectCounts, rankings, rate, rateCounts, verdict } from '../src/assess.js';
import { absences, restDays, returnDate, seasonStats, squadOf } from '../src/analysis.js';
import { parseCsv, parseDate, seasonStart, toFixtures, toMatches } from '../src/data.js';
import { createEngine } from '../src/engine.js';
import { createEspn, parseBooks, parseEvent, parseOdds, parseProps, parseReport } from '../src/espn.js';
import { Cache } from '../src/http.js';
import { fit, predict, scoreMatrix } from '../src/model.js';
import { betWon, bestBets, describe, evaluate, playerForm } from '../src/picks.js';
import { createSnai } from '../src/snai.js';
import { createNews, parseRss, rankNews, selectNews, topics } from '../src/news.js';
import { bestGroup, fairChances, fromProbabilities, implied, movement, pickScore, predictFromOdds, scoreChances, toDecimal } from '../src/odds.js';
import { createApp } from '../src/server.js';
import { buildSite, faults } from '../src/site.js';
import { Settings, parseManual } from '../src/settings.js';
import { findTeam } from '../src/teams.js';
import { Tracker } from '../src/track.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const close = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} is not close to ${b}`);
const dirs = [];
const tempDir = async () => { const d = await mkdtemp(join(tmpdir(), 'football-')); dirs.push(d); return d; };
after(() => Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))));

/* ---------- results feed and model ---------- */

const TEAMS = { Inter: 1.6, Milan: 1.2, Juventus: 1.2, Roma: 1, Lecce: 0.8, Verona: 0.7 };
function league(seasons, seed = 1) {
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const poisson = (l) => { let k = 0, p = rand(); while (p > Math.exp(-l)) { k++; p *= rand(); } return k; };
  const names = Object.keys(TEAMS);
  return seasons.flatMap((season) => names.flatMap((h) => names.filter((a) => a !== h).map((a) => [h, a])).map(([home, away], i) => ({
    season, date: Date.UTC(season, 7, 1) + i * 3 * DAY, home, away,
    hg: poisson(1.5 * TEAMS[home] / TEAMS[away]), ag: poisson(1.2 * TEAMS[away] / TEAMS[home]), hst: null, ast: null, odds: [null, null, null],
  })));
}
const SERIE_A = league([2023, 2024, 2025]);

test('reads results, skipping unplayed and blank rows', () => {
  const m = toMatches(parseCsv('\uFEFFDiv,Date,HomeTeam,AwayTeam,FTHG,FTAG\r\nI1,22/08/2026,Inter,"Monza, AC",4,1\r\nI1,23/08/26,Roma,Lecce,,\r\n,,,,,\r\n'), 2026);
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].away, m[0].hg, m[0].hxg], ['Monza, AC', 4, null]);
  assert.ok(Number.isNaN(parseDate('')));
  assert.equal(seasonStart(new Date('2026-06-30T12:00:00Z')), 2025);
});

test('the model favours stronger teams and never sees the future', () => {
  const asOf = Date.UTC(2025, 8, 15);
  const p = predict(fit(SERIE_A, { asOf }), 'Inter', 'Verona');
  close(p.pHome + p.pDraw + p.pAway, 1, 1e-9);
  assert.ok(p.pHome > 0.6);
  const changed = SERIE_A.map((m) => (m.date >= asOf ? { ...m, hg: 9, ag: 0 } : m));
  assert.deepEqual(predict(fit(changed, { asOf }), 'Inter', 'Verona'), p);
  const model = fit(SERIE_A, { asOf });
  assert.ok(predict(model, 'Roma', 'Milan', { neutral: true }).pHome < predict(model, 'Roma', 'Milan').pHome);
});

test('the team analysis favours stronger teams, never sees the future and explains itself', () => {
  const asOf = Date.UTC(2025, 9, 25);
  const full = SERIE_A.map((m) => ({ ...m, hs: 5 * m.hg + 6, as: 5 * m.ag + 4, hst: 2 * m.hg, ast: 2 * m.ag, hc: 5, ac: 4, hy: 2, ay: 2, hr: 0, ar: 0, hxg: null, axg: null }));
  const ratings = rate(full, { asOf });
  const p = assess(ratings, 'Inter', 'Verona');
  close(p.pHome + p.pDraw + p.pAway, 1, 1e-9);
  assert.ok(p.pHome > 0.55 && p.pHome > assess(ratings, 'Verona', 'Inter').pAway && p.xgHome > p.xgAway);
  assert.deepEqual(assess(rate(full.map((m) => (m.date >= asOf ? { ...m, hg: 9, hs: 40 } : m)), { asOf }), 'Inter', 'Verona'), p);
  close(assess(ratings, 'Roma', 'Milan', { neutral: true }).pHome, assess(ratings, 'Milan', 'Roma', { neutral: true }).pAway, 1e-9);
  assert.ok(Number.isFinite(assess(ratings, 'Inter', 'Newcomer').pHome));

  const season = full.filter((m) => m.season === 2025);
  const teams = Object.keys(TEAMS);
  const ranks = rankings({ season, teams, ratings });
  assert.equal(rankings({ season: season.slice(0, 3), teams: ['Inter'], ratings }), null, 'too early in the season');
  assert.ok(ranks.attack.get('Inter').rank < ranks.attack.get('Verona').rank);
  const side = (team, extra) => ({ league: 'Serie A', team, ranks, recent: [{ result: 'W' }], rest: 7, absences: [], ...extra });
  const match = { home: { id: '1', name: 'Inter' }, away: { id: '2', name: 'Verona' } };
  const met = [2, 3, 1].map((n) => ({ homeId: '2', homeScore: 0, awayScore: n }));
  const missing = [{ name: 'Key Man', regular: true, certainty: 'out' }, { name: 'Rumour', regular: true, certainty: 'check' }];
  const all = aspects({ match, home: side('Inter'), away: side('Verona', { rest: 3, recent: [{ result: 'L' }], absences: missing }), h2h: met });
  const by = Object.fromEntries(all.map((x) => [x.key, x]));
  assert.deepEqual(['attack', 'form', 'rest', 'absences', 'meetings'].map((k) => by[k].better), Array(5).fill('home'));
  assert.deepEqual([by.absences.home.value, by.absences.away.value, by.meetings.home.value, by.rest.away.value], [0, 1, 3, 3], 'rumours are not counted');
  const said = verdict(match, all);
  assert.match(said[0], /^Inter look stronger: better in .*attack/);
  assert.deepEqual(said.slice(1), ['Inter are in better form.', 'Inter are better rested.']);
  const foreign = aspects({ match, home: side('Inter'), away: side('Verona', { league: 'La Liga' }) });
  assert.equal(foreign.find((x) => x.key === 'attack').better, null, 'places in different leagues are not compared');
  const nothing = side(null, { league: null, ranks: null, recent: [], rest: null });
  assert.deepEqual(aspects({ match, home: nothing, away: nothing }), []);
});

test('expected shots and corners follow past matches and never the future', () => {
  const asOf = Date.UTC(2025, 9, 25);
  const strong = { Inter: 6, Verona: -4 };
  const full = SERIE_A.map((m) => ({ ...m, hs: 13 + (strong[m.home] ?? 0), as: 11 + (strong[m.away] ?? 0), hst: null, ast: null, hc: 6, ac: 4 }));
  const x = expectCounts(rateCounts(full, { asOf }), 'Inter', 'Verona');
  assert.deepEqual(Object.keys(x), ['shots', 'corners'], 'a figure the feed does not have is left out');
  assert.ok(x.shots.home.mean > 15 && x.shots.away.mean < 10);
  close(x.shots.total.mean, x.shots.home.mean + x.shots.away.mean, 1e-9);
  for (const k of ['home', 'away', 'total']) assert.ok(x.shots[k].low < x.shots[k].mean && x.shots[k].mean < x.shots[k].high);
  close(x.corners.home.mean, 6, 0.5);
  assert.deepEqual(expectCounts(rateCounts(full.map((m) => (m.date >= asOf ? { ...m, hs: 40 } : m)), { asOf }), 'Inter', 'Verona'), x);
  assert.equal(expectCounts(rateCounts(SERIE_A, { asOf }), 'Inter', 'Verona'), null);
});

test('season statistics split home and away', () => {
  const m = [
    { home: 'A', away: 'B', hg: 2, ag: 0, hs: 10, as: 4 }, { home: 'B', away: 'A', hg: 3, ag: 3, hs: 8, as: 6 },
  ];
  const s = seasonStats(m, 'A');
  assert.deepEqual([s.played, s.points, s.scored, s.shots, s.cleanSheets, s.over25, s.xg], [2, 2, 2.5, 8, 0.5, 0.5, null]);
  assert.equal(seasonStats(m, 'A', 'home').wins, 1);
  assert.equal(seasonStats(m, 'Nobody'), null);
});

test('matches team names from different sources', () => {
  assert.deepEqual(findTeam('Internazionale', ['Inter', 'Milan']).matches, ['Inter']);
  assert.deepEqual(findTeam('AC Milan', ['Inter', 'Milan']).matches, ['Milan']);
  assert.deepEqual(findTeam('Manchester United', ['Man City', 'Man United']).matches, ['Man United']);
  assert.deepEqual(findTeam('constructor', ['Inter']).matches, []);
});

/* ---------- odds ---------- */

test('converts odds and rejects nonsense', () => {
  assert.equal(toDecimal('+165'), 2.65);
  assert.equal(toDecimal(-200), 1.5);
  assert.equal(toDecimal('EVEN'), 2);
  for (const bad of [null, '', 'OFF', 50, undefined]) assert.equal(toDecimal(bad), null);
  assert.equal(implied([2, null, 3]), null);
  assert.equal(implied([10, 10, 10]), null);
  close(implied([2, 4, 4]).reduce((a, b) => a + b), 1, 1e-9);
});

test('score probabilities reproduce the odds exactly', () => {
  for (const [target, over] of [[[0.45, 0.27, 0.28], 0.52], [[0.9, 0.07, 0.03], 0.75], [[0.04, 0.1, 0.86], 0.6], [[0.33, 0.34, 0.33], 0.3]]) {
    const p = fromProbabilities(target, { line: 2.5, over });
    close(p.pHome, target[0], 1e-6); close(p.pDraw, target[1], 1e-6); close(p.pAway, target[2], 1e-6);
    close(p.over25, over, 0.08);
    assert.ok(p.over15 > p.over25 && p.over25 > p.over35);
  }
});

test('takes more margin off outsiders than off favourites', () => {
  const odds = [1.4, 4.75, 7.5];
  const [fair, even] = [fairChances(odds), implied(odds)];
  close(fair.reduce((a, b) => a + b), 1, 1e-9);
  assert.ok(fair[0] > even[0] && fair[2] < even[2]);
  fairChances([2.7, 2.7, 2.7]).forEach((p) => close(p, 1 / 3, 1e-9));
  assert.deepEqual(fairChances([3.1, 3.1, 3.1]), implied([3.1, 3.1, 3.1])); // no margin at all
  assert.equal(fairChances([2, null, 3]), null);
});

test('score corrections change the scores, not the result', () => {
  const sum = (scores, ok) => scores.filter(ok).reduce((s, x) => s + x.p, 0);
  const s = scoreChances(1.5, 1.1, [0.5, 0.26, 0.24]);
  close(sum(s, () => true), 1, 1e-9);
  close(sum(s, (x) => x.h > x.a), 0.5, 1e-9); close(sum(s, (x) => x.h === x.a), 0.26, 1e-9);
  const plain = scoreMatrix(1.5, 1.1, -0.05);
  const own = scoreChances(1.5, 1.1);
  close(sum(own, (x) => x.h > x.a), sum(plain, (x) => x.h > x.a), 1e-9);
  const at = (list, h, a) => list.find((x) => x.h === h && x.a === a).p;
  assert.ok(at(own, 0, 0) < at(plain, 0, 0) && at(own, 2, 2) > at(plain, 2, 2));
  assert.ok(own.every((x) => x.p >= 0));
});

test('finds the likeliest group of scores', () => {
  const p = predictFromOdds([{ home: 1.95, draw: 3.4, away: 4.2 }], { line: 2.5, over: 2.1, under: 1.75 });
  const g = bestGroup(p);
  assert.deepEqual(g.scores, ['0-0', '1-0', '0-1', '1-1']);
  assert.deepEqual(g.lists, ['Ris esatto a gruppi', 'Ris esatto multi 4']);
  const all = scoreChances(p.xgHome, p.xgAway, [p.pHome, p.pDraw, p.pAway]);
  close(g.p, all.filter((x) => x.h < 2 && x.a < 2).reduce((s, x) => s + x.p, 0), 1e-9);
  assert.ok(g.fair * g.p >= 1 && (g.fair - 0.011) * g.p < 1);
  const strong = (home, away) => bestGroup(predictFromOdds([{ home, draw: 5.5, away }], { line: 2.5, over: 1.6, under: 2.4 })).scores;
  assert.deepEqual(strong(1.33, 9), ['2-0', '2-1', '3-0', '3-1']);
  assert.deepEqual(strong(9, 1.33), ['0-2', '1-2', '0-3', '1-3']);
  assert.equal(bestGroup({ pHome: 0.5, pDraw: 0.3, pAway: 0.2 }), null);
});

test('averages bookmakers, ignores broken ones, and agrees with itself', () => {
  const a = { home: 1.5, draw: 4.2, away: 7 };
  const p = predictFromOdds([a, { home: 1.4, draw: 4.6, away: 8 }, { home: null, draw: 3, away: 3 }]);
  assert.ok(p.pHome > predictFromOdds([a]).pHome);
  assert.match(pickScore(p), /^[1-9]-\d$/);
  assert.equal(predictFromOdds([{ home: 1.01, draw: 1.01, away: 1.01 }]), null);
  assert.equal(pickScore({ pHome: 0.5, pDraw: 0.25, pAway: 0.25, topScores: [{ h: 1, a: 1 }, { h: 2, a: 1 }] }), '2-1');
});

const ESPN_ODDS = {
  provider: { name: 'DraftKings' }, overUnder: 2.5,
  moneyline: { home: { open: { odds: '+130' }, close: { odds: '-110' } }, draw: { open: { odds: '+240' }, close: { odds: '+250' } }, away: { open: { odds: '+200' }, close: { odds: '+290' } } },
  total: { over: { close: { line: 'o2.5', odds: '-120' } }, under: { close: { line: 'u2.5', odds: '-105' } } },
};

test('reads opening and current odds, and how they moved', () => {
  const o = parseOdds([null, ESPN_ODDS]);
  close(o.now.home, 1.909); close(o.open.home, 2.3);
  assert.equal(o.total.line, 2.5);
  assert.ok(movement(o).home > 5);
  assert.equal(parseOdds([null]), null);
  assert.equal(parseOdds(undefined), null);
  const books = parseBooks([ESPN_ODDS, { provider: { name: 'Bet 365' }, homeTeamOdds: { odds: { value: 1.9 } }, drawOdds: { value: 3.5 }, awayTeamOdds: { odds: { value: 4 } } }, { provider: { name: 'Empty' } }]);
  assert.deepEqual(books.map((b) => b.name), ['DraftKings', 'Bet365']);
  assert.deepEqual(books[1].odds, { home: 1.9, draw: 3.5, away: 4 });
});

test('reads every bookmaker in the fixtures file', () => {
  const [f] = toFixtures(parseCsv('Div,Date,HomeTeam,AwayTeam,B365H,B365D,B365A,BWH,BWD,BWA,B365>2.5,B365<2.5\nI1,20/12/2026,Roma,Lecce,1.5,4,7,,,,1.8,2\n'));
  assert.deepEqual(f.books, [{ name: 'Bet365', odds: { home: 1.5, draw: 4, away: 7 }, total: { line: 2.5, over: 1.8, under: 2 } }]);
});

test('typed odds accept commas and explain mistakes', () => {
  const m = parseManual({ name: '  Snai ', home: '2,45', draw: '3.2', away: 3 });
  assert.deepEqual(m, { name: 'Snai', odds: { home: 2.45, draw: 3.2, away: 3 }, total: null });
  assert.throws(() => parseManual({ home: '', draw: 3, away: 3 }), /Home win/);
  assert.throws(() => parseManual({ home: 'abc', draw: 3, away: 3 }), /Home win/);
  assert.throws(() => parseManual({ home: 20, draw: 30, away: 40 }), /don't fit together/);
  assert.throws(() => parseManual({ home: 2.4, draw: 3.2, away: 3, over: 1.9 }), /Under 2.5/);
});

/* ---------- news and absences ---------- */

test('recognises injury, suspension and return headlines in several languages', () => {
  assert.deepEqual(topics('Infortunio per Lautaro: lesione muscolare'), ['injury']);
  assert.deepEqual(topics('Bastoni squalificato, niente Lazio'), ['suspension']);
  assert.ok(topics('Saka ruled out with hamstring problem').includes('injury'));
  assert.ok(topics('Müller fällt verletzt aus').includes('injury'));
  assert.ok(topics('Bajas del Barcelona: dos lesionados').includes('injury'));
  assert.deepEqual(topics('Band plays at the stadium'), []);
  assert.deepEqual(topics('Mogol: Lazio squadra forte'), []);
});

const rss = (items) => `<rss>${items.map(([t, d, s = 'Paper']) => `<item><title>${t} - ${s}</title><link>https://news.example/${encodeURIComponent(t)}</link><pubDate>${new Date(d).toUTCString()}</pubDate><source url="https://x">${s}</source></item>`).join('')}</rss>`;

test('reads headlines safely', () => {
  const [a] = parseRss(rss([['L&amp;#39;Inter &amp;amp; Milan', Date.now()]]));
  assert.equal(a.title, "L'Inter & Milan");
  assert.equal(a.source, 'Paper');
  assert.deepEqual(parseRss('<rss><item><title>x</title><link>javascript:alert(1)</link><pubDate>Mon, 21 Dec 2026 10:00:00 GMT</pubDate></item></rss>'), []);
  assert.deepEqual(parseRss('<html>blocked</html>'), []);
  assert.deepEqual(parseRss(null), []);
});

test('links headlines to players and removes ads, repeats, other sports and old stories', () => {
  const now = Date.now();
  const team = { fullName: 'Internazionale', name: 'Inter' };
  const squad = [{ id: '1', name: 'Lautaro Martínez' }, { id: '2', name: 'Alessandro Bastoni' }, { id: '3', name: 'Josep Martínez' }];
  const item = (title, age = 1) => ({ title, link: 'https://x/', source: 's', date: now - age * HOUR });
  const got = selectNews([
    item('Inter, Bastoni infortunato'), item('Inter, Bastoni infortunato', 2), item('Pronostico Inter-Lazio: quote e scommesse'),
    item('Inter, Martinez squalificato'), item('Lautaro Martinez recupera'), item('Il Torino cerca un attaccante'), item('Inter femminile vince'), item('Inter vecchia notizia', 200),
    item('Inter, bus contro tram: quattro feriti'), item('Recuperi palla Inter 2017-2018'), item('Inter, formazioni ufficiali di ieri', 30), item('BK Inter 80 - 71 Lucenec: resoconto partita'),
  ], team, squad, { now, lastMatch: now - 24 * HOUR });
  assert.deepEqual(got.map((n) => [n.title, n.players]), [
    ['Inter, Bastoni infortunato', ['Alessandro Bastoni']], ['Inter, Martinez squalificato', []], ['Lautaro Martinez recupera', ['Lautaro Martínez']],
  ], 'a shared surname is not pinned on anyone');
  assert.equal(rankNews([{ topics: [], date: 5 }, { topics: ['injury'], date: 1 }])[0].topics[0], 'injury');
});

const player = (i) => ({ id: String(i), name: `Player${i} Surname${i}`, pos: 'M' });
const report = (date, xi, { bench = [], red = [], slug = 'ita.1' } = {}) => ({
  id: String(date), date, slug, done: true, teams: { 9: { xi: xi.map(player), bench: bench.map(player), red, goals: {}, stats: {} } },
});
const XI = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const KICKOFF = Date.UTC(2026, 11, 28, 19);

test('finds likely absences and says how it knows', () => {
  const reports = [report(KICKOFF - 20 * DAY, XI), report(KICKOFF - 13 * DAY, XI), report(KICKOFF - 6 * DAY, [...XI.slice(1), 12], { red: ['2'] })];
  const squad = squadOf(reports, '9');
  const headline = (n, age) => ({ topics: ['injury'], players: [`Player${n} Surname${n}`], title: 'Hurt', link: 'https://x/', source: 's', date: KICKOFF - age * DAY });
  const base = { teamId: '9', slug: 'ita.1', kickoff: KICKOFF, squad, reports, lineup: null, official: [], news: [headline(3, 1), headline(4, 10)] };
  const got = Object.fromEntries(absences(base).map((a) => [a.name.split(' ')[0], a.certainty]));
  assert.deepEqual(got, { Player2: 'doubt', Player1: 'check', Player3: 'check' }, 'player 4 has started a match since that headline');
  // A red card in another competition does not suspend anyone here.
  assert.ok(!absences({ ...base, slug: 'uefa.champions' }).some((a) => a.certainty === 'doubt'));
});

test('official injury notes respect the expected return date', () => {
  const reports = [1, 2, 3].map((i) => report(KICKOFF - i * 7 * DAY, XI)).reverse();
  const base = { teamId: '9', slug: 'eng.1', kickoff: KICKOFF, squad: squadOf(reports, '9'), reports, lineup: null, news: [] };
  const note = (note, status = 'injured', chance = 0) => absences({ ...base, official: [{ name: 'Player5 Surname5', short: 'Surname5', status, note, chance, minutes: 900 }] })[0].certainty;
  assert.equal(note('Knee injury - Expected back 16 Jan'), 'out');
  assert.equal(note('Knee injury - Expected back 27 Dec'), 'check');
  assert.equal(note('Knock - 75% chance of playing', 'doubtful', 75), 'doubt');
  assert.equal(returnDate('Suspended until 2 Jan', KICKOFF), Date.UTC(2027, 0, 2), 'crosses the new year');
  assert.equal(returnDate('Unknown return date', KICKOFF), null);
});

test('an official line-up overrides rumours', () => {
  const reports = [1, 2, 3].map((i) => report(KICKOFF - i * 7 * DAY, XI)).reverse();
  const got = absences({
    teamId: '9', slug: 'ita.1', kickoff: KICKOFF, squad: squadOf(reports, '9'), reports, official: [], news: [{ topics: ['injury'], players: ['Player3 Surname3'], title: 't', link: 'https://x/', date: KICKOFF }],
    lineup: { xi: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map(player), bench: [player(2)] },
  });
  assert.deepEqual(got.map((a) => [a.name.split(' ')[0], a.certainty]), [['Player1', 'out'], ['Player2', 'bench']]);
});

test('counts rest days', () => {
  assert.equal(restDays(KICKOFF, [{ date: KICKOFF - 3 * DAY }]), 3);
  assert.equal(restDays(KICKOFF, []), null);
});

/* ---------- storage ---------- */

const pre = (id, date, extra = {}) => ({ id, slug: 'ita.1', date, state: 'pre', off: false, home: { name: 'A', score: null }, away: { name: 'B', score: null }, ...extra });
const PRED = { pHome: 0.6, pDraw: 0.25, pAway: 0.15, over25: 0.55, btts: 0.5, score: '2-1', source: 'odds' };

test('predictions are frozen at kick-off, scored after, and survive a restart', async () => {
  const file = join(await tempDir(), 'sub', 'p.json');
  const t = new Tracker(file);
  await t.load();
  const now = Date.now();
  t.record(pre('1', now + HOUR), PRED);
  const bet = (key, price, range = 'best') => ({ id: '1', date: now + HOUR, key, price, range, p: 0.7 });
  t.recordBets([bet('O2.5', 1.5), bet('GG', 1.4), bet('P:shots:2:77', 2.5, 'risky'), bet('P:goals:1:88', 3, 'risky')]);
  t.recordSingle({ ...bet('1', 1.5), text: 'A to win', book: 'Bet365' });
  t.recordSingle({ ...bet('P:shots:2:77', 1.4), text: 'Shooter 2+ shots', book: 'Bet365' }); // the last one before kick-off counts
  t.recordSingle({ ...bet('2', 1.5), date: now - 1 }); // too late
  t.record(pre('1', now + HOUR), PRED); // a later update keeps them
  t.record(pre('2', now + HOUR), PRED);
  t.record(pre('3', now - HOUR), PRED); // already started
  t.record(pre('1', now + HOUR, { state: 'in' }), { ...PRED, pHome: 0.99 });
  assert.equal(t.get('3'), null);
  assert.equal(t.get('1').p[0], 0.6);
  const end = (h, a, fullTime) => ({ state: 'post', fullTime, home: { score: h }, away: { score: a } });
  assert.ok(t.needsReport('1') && !t.needsReport('2'));
  t.settle({ id: '1', ...end(3, 0, true) }, { teams: { 9: { apps: { 77: ['Shooter', 'F', 1, 2, 1, 0, 0, 0, 0, 0, 0] } } } });
  t.settle({ id: '2', ...end(5, 4, false) }); // decided on penalties
  assert.deepEqual({ ...t.summary(), recent: 0 }, { n: 1, hits: 1, expected: 0.6, exact: 0, over: 1, bets: { best: { n: 2, hits: 1, expected: 1.4, profit: -0.5 }, risky: { n: 1, hits: 1, expected: 0.7, profit: 1.5 }, single: { n: 1, hits: 1, expected: 0.7, profit: 1.4 - 1 } }, recent: 0 });
  assert.deepEqual([t.get('1').single.text, t.get('1').single.won], ['Shooter 2+ shots', true]);
  await t.save();
  const again = new Tracker(file);
  await again.load();
  assert.equal(again.summary().n, 1);
});

test('a damaged file is set aside, not lost or fatal', async () => {
  const dir = await tempDir();
  await writeFile(join(dir, 'p.json'), '{"1": {"da');
  await writeFile(join(dir, 's.json'), 'oops');
  const t = new Tracker(join(dir, 'p.json'));
  await t.load();
  assert.equal(t.summary().n, 0);
  assert.ok((await readdir(dir)).some((f) => f.includes('damaged')));
  const s = new Settings(join(dir, 's.json'));
  await s.load();
  assert.equal(s.bookmaker, 'auto');
  await Promise.all([s.setBookmaker('Bwin'), s.setManual('5', { name: 'Snai' }, Date.now() + DAY)]);
  const s2 = new Settings(join(dir, 's.json'));
  await s2.load();
  assert.deepEqual([s2.bookmaker, s2.manual('5').name], ['Bwin', 'Snai']);
});

test('the cache shares requests, keeps old data when a source fails, and retries', async () => {
  const c = new Cache();
  let calls = 0;
  const load = async () => ++calls;
  assert.deepEqual(await Promise.all([c.get('a', 1e6, load), c.get('a', 1e6, load)]), [1, 1]);
  const fail = async () => { throw new Error('down'); };
  assert.equal(await c.get('a', 0, fail), 1);
  assert.equal(await c.get('a', 0, fail), 1, 'still there after a second failure');
  await assert.rejects(c.get('b', 0, fail), /down/);
  assert.equal(await c.get('b', 0, async () => 'ok'), 'ok');
});

/* ---------- the whole app, with every source faked ---------- */

const espnEvent = (id, date, home, away, { state = 'pre', name = 'STATUS_SCHEDULED', score = ['0', '0'], odds = [ESPN_ODDS] } = {}) => ({
  id, date: new Date(date).toISOString(), status: { type: { state, name, shortDetail: name } },
  competitions: [{ competitors: [['home', home, score[0]], ['away', away, score[1]]].map(([homeAway, [tid, n], s]) => ({ homeAway, score: s, team: { id: tid, displayName: n, shortDisplayName: n } })), odds }],
});
const INTER = ['110', 'Internazionale'];
const LECCE = ['113', 'Lecce'];

async function app({ events, down = [], summary = null, cup = [], boards = {} } = {}) {
  const at = Date.now();
  const list = events ?? [espnEvent('1', at + 30 * HOUR, INTER, LECCE), espnEvent('2', at + 50 * HOUR, LECCE, INTER, { odds: [] }), espnEvent('3', at + 60 * HOUR, INTER, ['999', 'Unknown FC'], { odds: null })];
  const get = async (url) => {
    if (down.some((d) => url.includes(d))) throw new Error('source down');
    if (url.includes('ita.1/scoreboard')) return { events: list };
    if (url.includes('uefa.champions/scoreboard')) return { events: cup };
    if (url.includes('/scoreboard')) return { events: Object.entries(boards).find(([slug]) => url.includes(`/${slug}/`))?.[1] ?? [] };
    if (url.includes('ita.1/teams')) return { sports: [{ leagues: [{ teams: [INTER, LECCE].map(([id, displayName]) => ({ team: { id, displayName } })) }] }] };
    if (url.includes('/summary')) return summary;
    if (url.includes('/standings')) return { children: [{ standings: { entries: [{ team: { id: '110' }, stats: [{ name: 'rank', value: 1 }] }] } }] };
    return null;
  };
  const dataDir = await tempDir();
  const text = async () => { if (down.includes('news')) throw new Error('news down'); return rss([['Inter, tutti gli infortunati', at]]); };
  const engine = createEngine({
    dataDir, espn: createEspn({ dataDir, get }), news: createNews({ text, json: async () => null }),
    matches: async (code) => { if (down.includes('results')) throw new Error('results down'); return code === 'I1' ? SERIE_A : []; }, fixtures: async () => [],
  });
  await engine.start();
  return { engine, dataDir };
}

test('uses odds first, results when there are none, and nothing when it knows nothing', async () => {
  const { engine } = await app();
  const { matches, problems } = await engine.list();
  assert.deepEqual(problems, []);
  assert.deepEqual(matches.map((m) => m.prediction?.source ?? null), ['odds', 'model', null]);
  assert.equal(matches[0].home.name, 'Inter');
  const d = await engine.detail('ita.1', '1');
  assert.equal(d.homeTeam.table.rank, 1);
  assert.equal(d.homeTeam.news[0].topics[0], 'injury');
  assert.ok(d.reasons.length && d.model && d.movement && Array.isArray(d.aspects) && Array.isArray(d.verdict));
  assert.ok(!('ranks' in d.homeTeam), 'working data is not published');
  assert.equal(await engine.detail('ita.1', '12345'), null);
  assert.equal(await engine.detail('nope', '1'), null);
});

test('keeps working when any single source is down', async () => {
  for (const down of [['news'], ['results'], ['/summary'], ['/standings'], ['/teams'], ['eng.1/scoreboard']]) {
    const { engine } = await app({ down });
    const { matches } = await engine.list();
    assert.equal(matches[0].prediction.source, 'odds', String(down));
    const d = await engine.detail('ita.1', '1');
    assert.equal(d.prediction.source, 'odds', String(down));
    if (['news', '/summary', '/standings'].includes(down[0])) assert.ok(d.problems.length, `${down} should be reported`);
  }
  const { engine } = await app({ down: ['/scoreboard'] });
  await assert.rejects(engine.list(), /No match data/);
});

test('choosing a bookmaker and typing odds both change the prediction', async () => {
  const { engine } = await app();
  await engine.setBookmaker('Bet365');
  let d = await engine.detail('ita.1', '1');
  assert.deepEqual([d.prediction.label, d.prediction.missing], ['DraftKings', 'Bet365'], 'says when the chosen one has no odds');
  await assert.rejects(engine.setBookmaker('Nope'), /Unknown bookmaker/);
  const before = d.prediction.pHome;
  await engine.setManual('1', { name: 'Snai', home: '1,20', draw: '6,5', away: '13' });
  d = await engine.detail('ita.1', '1');
  assert.equal(d.prediction.label, 'Snai');
  assert.ok(d.prediction.pHome > before + 0.1);
  await engine.setManual('1', null);
  close((await engine.detail('ita.1', '1')).prediction.pHome, before, 1e-9);
  await assert.rejects(engine.setManual('77', { home: 2, draw: 3, away: 4 }), /no longer listed/);
});

test('after kick-off the saved prediction is shown, never in-play odds', async () => {
  const now = Date.now();
  const events = [espnEvent('1', now + 1500, INTER, LECCE)];
  const { engine } = await app({ events });
  const before = (await engine.list()).matches[0].prediction.pHome;
  await new Promise((r) => setTimeout(r, 1600));
  const m = (await engine.list()).matches[0];
  close(m.prediction.pHome, before, 0.001);
  assert.equal(m.prediction.label, 'Saved before kick-off');
  await assert.rejects(engine.setManual('1', { home: 2, draw: 3, away: 4 }), /already started/);
  assert.equal(parseEvent(espnEvent('1', now, INTER, LECCE, { state: 'in', name: 'STATUS_FIRST_HALF' }), 'ita.1').odds, null);
  assert.equal(parseEvent(espnEvent('1', now, INTER, LECCE, { name: 'STATUS_POSTPONED' }), 'ita.1').off, true);
  assert.equal(parseEvent({ id: '1', date: 'x', competitions: [{}] }, 'ita.1'), null);
  assert.equal(parseReport({}), null);
});

test('the web server serves the page and refuses other websites', async () => {
  const { engine } = await app();
  const server = createApp(engine, new URL('../public/', import.meta.url)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
  // fetch() does not allow a custom Host header, so use the lower-level client.
  const withHost = (host) => new Promise((resolve, reject) => httpRequest({ port, host: '127.0.0.1', path: '/api/ping', headers: { host } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject).end());
  try {
    assert.match(await (await fetch(base)).text(), /Football predictions/);
    for (const p of ['/app.js', '/style.css', '/api/matches', '/api/match/ita.1/1']) assert.equal((await fetch(base + p)).status, 200, p);
    for (const p of ['/../package.json', '/%2e%2e/bot.js', '/data/settings.json', '/api/match/ita.1/9', '/api/match/x/abc']) assert.equal((await fetch(base + p)).status, 404, p);
    assert.equal(await withHost('evil.example'), 403);
    assert.equal(await withHost(`localhost:${port}`), 200);
    assert.equal((await post('/api/bookmaker', '{"name":"Bet365"}', { origin: 'https://evil.example' })).status, 403);
    assert.equal((await post('/api/bookmaker', '{"name":"Bet365"}', { 'content-type': 'text/plain' })).status, 403);
    assert.equal((await post('/api/bookmaker', '{"name":"Bet365"}')).status, 200);
    assert.equal((await post('/api/bookmaker', '{bad')).status, 400);
    assert.equal((await post('/api/manual', '{"id":"1","odds":{"home":"x"}}')).status, 400);
    assert.equal((await post('/api/manual', 'null')).status, 400);
    assert.equal((await fetch(base, { method: 'DELETE' })).status, 405);
  } finally { server.closeAllConnections(); server.close(); }
});

test('the website is complete, and choices work in the browser without a server', async () => {
  const { engine } = await app();
  const out = await tempDir();
  assert.deepEqual(await buildSite(engine, out, { log() {} }), { done: 3, failed: 0 });
  const good = await engine.list({ withBooks: true });
  const broken = (change) => { const d = structuredClone(good); change(d); return faults(d).length; };
  assert.equal(broken(() => {}), 0);
  assert.equal(broken((d) => { d.matches = []; }), 0, 'a pause in the season is not a fault');
  assert.equal(broken((d) => { d.matches = []; d.problems = ['Serie A: HTTP 500']; }), 1);
  assert.equal(broken((d) => { d.matches.push(d.matches[0]); }), 1);
  assert.equal(broken((d) => { d.matches[0].prediction.pHome = NaN; }), 1);
  assert.equal(broken((d) => { d.matches[0].home.name = ''; }), 1);
  assert.equal(broken((d) => { d.picks.best.top = [{ text: 'x', price: 9, p: 0.7 }]; }), 1);
  const bad = structuredClone(good);
  bad.matches[0].prediction.pHome = 3;
  await assert.rejects(buildSite({ start() {}, tick() {}, flush() {}, detail: async () => ({}), list: async () => bad }, await tempDir(), { log() {} }), /Nothing was published/);
  await assert.rejects(buildSite({ start() {}, tick() {}, flush() {}, detail: async () => null, list: async () => good }, await tempDir(), { log() {} }), /could not be analysed/);
  const html = await readFile(join(out, 'index.html'), 'utf8');
  assert.ok(html.indexOf('src="site.js"') > 0 && html.indexOf('src="site.js"') < html.indexOf('src="app.js"'));
  assert.ok(!/(?:src|href)="\//.test(html), 'paths must be relative: the site lives in a subfolder');

  const store = new Map();
  const names = ['fetch', 'window', 'localStorage'];
  const old = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
  const fake = (n, value) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value });
  await writeFile(join(out, 'package.json'), '{"type":"module"}');
  fake('window', {});
  fake('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  fake('fetch', async (p) => { try { return new Response(await readFile(join(out, p))); } catch { return new Response('', { status: 404 }); } });
  try {
    await import(pathToFileURL(join(out, 'site.js')).href);
    const api = globalThis.window.siteApi;
    const pHome = async () => [(await api('/api/matches')).matches[0].prediction.pHome, (await api('/api/match/ita.1/1')).prediction.pHome];
    const [before] = await pHome();
    await api('/api/manual', { id: '1', odds: { name: 'Snai', home: '1,20', draw: '6,5', away: '13' } });
    const [inList, inDetail] = await pHome();
    assert.ok(inList > before + 0.1);
    close(inList, inDetail, 1e-9);
    await api('/api/manual', { id: '1', odds: null });
    await api('/api/bookmaker', { name: 'Bet365' });
    const d = await api('/api/match/ita.1/1');
    assert.deepEqual([d.prediction.label, d.prediction.missing], ['DraftKings', 'Bet365']);
    assert.equal((await api('/api/matches')).matches[1].prediction.source, 'model');
    await assert.rejects(api('/api/manual', { id: '1', odds: { home: 'x' } }), /Home win/);
    await assert.rejects(api('/api/match/ita.1/9'), /not available/);
  } finally {
    names.forEach((n, i) => (old[i] ? Object.defineProperty(globalThis, n, old[i]) : delete globalThis[n]));
  }
});

const P_ODDS = { ...predictFromOdds([{ home: 1.5, draw: 4.4, away: 7 }], { line: 2.5, over: 1.8, under: 2 }), source: 'odds', label: 'Bet365' };

test('bets take the best price, stay within the ranges and are ranked by value', () => {
  const offers = [
    { key: '1', price: 1.48, book: 'Bet365' }, { key: '1', price: 1.52, book: 'DraftKings' }, { key: 'O2.5', price: 1.8, book: 'Bet365' },
    { key: 'GG', price: 2, book: 'DraftKings' }, { key: 'NG', price: 9, book: 'DraftKings' }, { key: 'HO0.5', price: 3.4, book: 'DraftKings' },
  ];
  const { bets, compared } = evaluate(offers, P_ODDS);
  assert.equal(compared, 6);
  assert.equal(evaluate(offers, P_ODDS).single.key, bets[0].key, 'the pick of the match is its best-value bet');
  const wide = evaluate([{ key: '1', price: 1.8, book: 'Bet365' }, { key: 'X', price: 9, book: 'Bet365' }], { ...P_ODDS, pHome: 0.55, pDraw: 0.25, pAway: 0.2 });
  assert.deepEqual([wide.bets.length, wide.single.key], [0, '1'], 'nothing at 1.30-1.60: the nearest odds are used');
  assert.deepEqual(bets.map((b) => b.key).sort(), ['1', 'GG'], '1.80 and 9.00 are outside, and 3.40 for a near certainty is a mistake');
  const win = bets.find((b) => b.key === '1');
  assert.deepEqual([win.price, win.book, win.others, win.range], [1.52, 'DraftKings', [{ book: 'Bet365', price: 1.48 }], 'best']);
  close(win.p, P_ODDS.pHome, 1e-9);
  close(win.value, P_ODDS.pHome * 1.52 - 1, 1e-9);
  assert.deepEqual(evaluate(offers, { ...P_ODDS, source: 'model' }).bets, []);
  const other = evaluate(offers, P_ODDS, { model: { ...P_ODDS, pHome: 0.4, pDraw: 0.3, pAway: 0.3 } });
  assert.deepEqual(other.bets.map((b) => [b.key, b.value]), bets.map((b) => [b.key, b.value]), 'the team analysis is shown but does not change the choice');
  close(other.bets.find((b) => b.key === '1').own, 0.4, 1e-9);
  const d = describe(win, pre('9', Date.now() + HOUR));
  assert.deepEqual([d.text, d.kind, d.price], ['A to win', 'match', 1.52]);
  const all = [d, { ...d, key: 'GG', value: d.value - 0.1 }, { ...d, id: '10', value: 0.1 }, { ...d, id: '11', date: Date.now() - 1 }];
  assert.deepEqual(bestBets(all).best.top.map((b) => b.id), ['10', '9'], 'one per match, best first, nothing already started');
  assert.deepEqual(['1', 'X2', 'O1.5', 'U2.5', 'GG', 'NG', 'HO1.5', 'AU1.5'].map((k) => betWon(k, 1, 1)), [false, true, true, true, true, false, false, true]);
});

test('player bets need a regular starter who is expected to play', () => {
  const rep = (shots, started = 1) => ({ teams: { 9: { apps: { 7: ['Star Man', 'F', started, shots, 1, 0, 0, 0, 0, 0, 0], 8: ['Sub Man', 'M', 0, 3, 1, 0, 0, 0, 0, 0, 0] } } } });
  const form = playerForm([rep(3), rep(4), rep(2), rep(0)], '9');
  const offers = [{ key: 'P:shots:2:7', price: 1.45, book: 'DraftKings' }, { key: 'P:shots:2:8', price: 1.45, book: 'DraftKings' }, { key: 'P:shots:2:99', price: 1.45, book: 'DraftKings' }];
  const { bets } = evaluate(offers, P_ODDS, { form });
  assert.deepEqual(bets.map((b) => b.key), ['P:shots:2:7']);
  assert.ok(bets[0].p > 0.4 && bets[0].p < 0.75);
  const quiet = evaluate(offers, P_ODDS, { form: playerForm([rep(0), rep(0), rep(1), rep(0)], '9') }).bets[0];
  assert.ok(quiet.p < bets[0].p, 'recent form counts');
  const d = describe(bets[0], pre('9', Date.now() + HOUR));
  assert.deepEqual([d.text, d.kind, d.background[0]], ['Star Man 2+ shots', 'player', 'Did this in 3 of the last 4 matches played']);
  assert.deepEqual(evaluate(offers, P_ODDS, { form, skip: (x) => x.name === 'Star Man' }).bets, []);
  assert.equal(betWon('P:shots:2:7', 0, 0, rep(2)), true);
  assert.equal(betWon('P:shots:2:55', 0, 0, rep(2)), null, 'did not play');
});

test('reads the extra bets of both bookmakers', () => {
  const ref = (kind, id) => ({ $ref: `http://x/${kind}/${id}?lang=en` });
  const item = (name, price, { target, team, athlete } = {}) => ({ type: { name }, current: { over: { decimal: price }, ...(target !== undefined && { target: { value: target } }) }, ...(team && { team: ref('teams', team) }), ...(athlete && { athlete: ref('athletes', athlete) }) });
  assert.deepEqual(parseProps([
    item('Double Chance', 1.2, { team: 1 }), item('Double Chance', 1.8, { team: 2 }), item('Double Chance', 1.3),
    item('Both Teams To Score', 1.6), item('Both Teams To Score', 2.2),
    item('Team Total Goals', 1.7, { team: 2, target: 1.5 }), item('Team Total Goals', 2.1, { team: 2, target: 1.5 }),
    item('Shots Milestones', 1.4, { target: 2, athlete: 77 }), item('Anytime Goalscorer', 3, { athlete: 77 }), item('Correct Score', 8), item('Double Chance', null),
  ], '1', '2').map((o) => `${o.key} ${o.price}`), ['1X 1.2', 'X2 1.8', '12 1.3', 'GG 1.6', 'NG 2.2', 'AO1.5 1.7', 'AU1.5 2.1', 'P:shots:2:77 1.4', 'P:goals:1:77 3']);
  const v = (value) => ({ value });
  const [b] = parseBooks([{ provider: { name: 'Bet 365' }, homeTeamOdds: { odds: v(1.9) }, drawOdds: v(3.5), awayTeamOdds: { odds: v(4) },
    bettingOdds: { teamOdds: { preMatchDoubleChanceHomeOrDraw: v('1/4'), preMatchOverUnderHandicap: v('2.5'), preMatchGoalLineOver: v('4/5') }, playerOdds: { preMatchAnyTimeGoalScorer: [{ player: 'Star Man', value: '6/4' }] } } }]);
  assert.deepEqual([b.bets, b.scorers], [[{ key: '1X', price: 1.25 }, { key: 'O2.5', price: 1.8 }], [{ player: 'Star Man', price: 2.5 }]]);
});

test('reads Snai odds with few requests and never repeats a failed one', async () => {
  const dataDir = await tempDir();
  const now = Date.now();
  const calls = [];
  let broken = false;
  const line = (id, a, b) => ({ [id]: { marketActive: true, outcomes: { [id]: { players: { 0: { active: true, price: a } } }, [id + 1]: { players: { 0: { active: true, price: b } } } } } });
  const get = async (url) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(pathname.split('/').at(-1));
    assert.equal(searchParams.get('apiKey'), 'k');
    if (broken) throw new Error('down');
    return {
      '/v4/account': { subscriptions: [{ request_limit: 250, request_count: 10, is_active: true, bookmakers: { 'snai.it': {} } }] },
      '/v4/tournaments': [{ tournamentId: 5, tournamentName: 'Serie A', categoryName: 'Brazil' }, { tournamentId: 23, tournamentName: 'Serie A', categoryName: 'Italy' }],
      '/v4/markets': [{ marketId: 1010, sportId: 10, playerProp: false, period: 'fulltime', marketType: 'totals', handicap: 2.5, outcomes: [{ outcomeId: 1010, outcomeName: 'Over' }, { outcomeId: 1011, outcomeName: 'Under' }] }],
      '/v4/participants': { 1: 'Inter Milano', 2: 'US Lecce' },
      '/v4/odds-by-tournaments': [{ fixtureId: 'x', participant1Id: 1, participant2Id: 2, tournamentId: 23, startTime: new Date(now + 30 * HOUR).toISOString(),
        bookmakerOdds: { 'snai.it': { suspended: false, markets: { 101: { outcomes: Object.fromEntries([[101, 1.5], [102, 4.2], [103, 6.5]].map(([i, price]) => [i, { players: { 0: { active: true, price } } }])) }, ...line(1010, 1.8, 1.95) } } } }],
    }[pathname];
  };
  const match = pre('1', now + 30 * HOUR, { home: { name: 'Inter', fullName: 'Internazionale' }, away: { name: 'Lecce', fullName: 'Lecce' } });
  const s = createSnai({ dataDir, get, key: async () => 'k' });
  await s.refresh([match]);
  assert.equal(s.problem, null);
  assert.deepEqual(s.find(match).prices, { 1: 1.5, X: 4.2, 2: 6.5, 'O2.5': 1.8, 'U2.5': 1.95 });
  assert.equal(s.find({ ...match, home: { name: 'Roma' }, away: { name: 'Milan' } }), null);
  assert.equal(calls.length, 5);
  await s.refresh([match], now + HOUR);
  assert.equal(calls.length, 5, 'too soon to ask again');
  broken = true;
  await s.refresh([match], now + 5 * HOUR);
  await s.refresh([match], now + 5.1 * HOUR);
  assert.equal(calls.length, 6);
  assert.match(s.problem, /down/);
  assert.ok(s.find(match), 'the last good odds are kept');
  const again = createSnai({ dataDir, get, key: async () => null });
  await again.load();
  await again.refresh([match], now + 99 * HOUR);
  assert.ok(again.find(match));
  assert.equal(calls.length, 6, 'without a key nothing is asked');
});

test('a competition on a break shows its next round, and hidden ones are never listed', async () => {
  const now = Date.now();
  const { engine } = await app({ cup: [20, 21, 28].map((d, i) => espnEvent(String(50 + i), now + d * DAY, INTER, LECCE, { odds: [] })),
    boards: Object.fromEntries([['ger.1', 60, 17], ['ita.coppa_italia', 61, 21], ['eng.1', 62, 17], ['eng.2', 63, 2], ['por.1', 64, 2]].map(([slug, id, d]) => [slug, [espnEvent(String(id), now + d * DAY, INTER, LECCE, { odds: [] })]])) });
  const { matches } = await engine.list();
  assert.deepEqual(matches.map((m) => m.id).filter((id) => +id >= 60), ['60', '61']);
  assert.deepEqual(matches.filter((m) => m.slug === 'uefa.champions').map((m) => m.id), ['50', '51']);
});

test('the background update saves predictions and scores finished matches', async () => {
  const now = Date.now();
  const { engine, dataDir } = await app();
  await engine.tick();
  await engine.flush();
  const file = join(dataDir, 'predictions.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(saved).sort(), ['1', '2']);
  // Pretend match 1 was three hours ago and has finished.
  saved['1'].date = now - 3 * HOUR;
  const second = await app({ events: [espnEvent('1', now - 3 * HOUR, INTER, LECCE, { state: 'post', name: 'STATUS_FULL_TIME', score: ['2', '0'] })] });
  await writeFile(join(second.dataDir, 'predictions.json'), JSON.stringify(saved));
  await second.engine.start();
  await second.engine.tick();
  assert.equal((await second.engine.list()).accuracy.n, 1);
});
