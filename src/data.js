// Results and fixtures from football-data.co.uk (free, no API key).

const BASE = 'https://www.football-data.co.uk';
const DAY = 86_400_000;

export const LEAGUES = {
  I1: { name: 'Serie A', aliases: ['seriea', 'italy'], topTier: true },
  E0: { name: 'Premier League', aliases: ['epl', 'premier', 'england'], topTier: true },
  SP1: { name: 'La Liga', aliases: ['laliga', 'liga', 'spain'], topTier: true },
  D1: { name: 'Bundesliga', aliases: ['germany'], topTier: true },
  F1: { name: 'Ligue 1', aliases: ['france'], topTier: true },
  I2: { name: 'Serie B', aliases: ['serieb'], topTier: false },
  E1: { name: 'Championship', aliases: ['efl'], topTier: false },
  N1: { name: 'Eredivisie', aliases: ['netherlands'], topTier: true },
  P1: { name: 'Primeira Liga', aliases: ['portugal'], topTier: true },
};

export const normalise = (s) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function findLeague(text) {
  const q = normalise(text).replaceAll(' ', '');
  if (!q) return null;
  for (const [code, l] of Object.entries(LEAGUES)) {
    if (q === code.toLowerCase() || q === normalise(l.name).replaceAll(' ', '') || l.aliases.includes(q)) return code;
  }
  return null;
}

function splitLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

export function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.replaceAll(',', '').trim());
  if (!lines.length) return [];
  const header = splitLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((l) => {
    const cells = splitLine(l);
    return Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
  });
}

/** dd/mm/yyyy or dd/mm/yy -> UTC midnight timestamp, or NaN. */
export function parseDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(s ?? '');
  if (!m) return NaN;
  return Date.UTC(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1]);
}

const num = (s) => (s === undefined || s === '' ? null : Number.isFinite(+s) ? +s : null);

export function toMatches(rows, season) {
  return rows
    .map((r) => ({
      season,
      date: parseDate(r.Date),
      home: r.HomeTeam,
      away: r.AwayTeam,
      hg: num(r.FTHG),
      ag: num(r.FTAG),
      hst: num(r.HST),
      ast: num(r.AST),
      hxg: num(r.HxG), axg: num(r.AxG), hs: num(r.HS), as: num(r.AS), hc: num(r.HC), ac: num(r.AC),
      hy: num(r.HY), ay: num(r.AY), hr: num(r.HR), ar: num(r.AR),
      odds: [num(r.AvgH), num(r.AvgD), num(r.AvgA)],
      over: [num(r['Avg>2.5']), num(r['Avg<2.5'])],
    }))
    .filter((m) => m.home && m.away && m.hg !== null && m.ag !== null && !Number.isNaN(m.date))
    .sort((a, b) => a.date - b.date);
}

/** Year in which the season containing `date` starts (seasons roll over in July). */
export const seasonStart = (date) => date.getUTCFullYear() - (date.getUTCMonth() < 6 ? 1 : 0);

const seasonCode = (year) => String(year % 100).padStart(2, '0') + String((year + 1) % 100).padStart(2, '0');

async function getCsv(path) {
  let res;
  try {
    res = await fetch(`${BASE}/${path}`, { signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new Error(`Could not reach football-data.co.uk (${e.name === 'TimeoutError' ? 'timed out' : e.message})`);
  }
  if (res.status === 404) return null; // e.g. a season that has not started yet
  if (!res.ok) throw new Error(`football-data.co.uk returned HTTP ${res.status}`);
  const text = await res.text();
  return /^\uFEFF?Div,/.test(text) ? parseCsv(text) : null;
}

export async function loadMatches(league, years) {
  const seasons = await Promise.all(
    years.map(async (y) => toMatches((await getCsv(`mmz4281/${seasonCode(y)}/${league}.csv`)) ?? [], y)),
  );
  return seasons.flat().sort((a, b) => a.date - b.date);
}

// Bookmakers in the fixtures file. Their odds are snapshots, refreshed about twice a week.
const BOOKS = {
  B365: 'Bet365', BW: 'Bwin', BFD: 'Betfred', BV: 'BetVictor', PP: 'Paddy Power', SKB: 'Sky Bet',
  BFE: 'Betfair Exchange', Avg: 'Market average',
};
export const SNAPSHOT_BOOKS = Object.values(BOOKS);

export function toFixtures(rows) {
  return rows
    .map((r) => ({
      league: r.Div, date: parseDate(r.Date), home: r.HomeTeam, away: r.AwayTeam,
      books: Object.entries(BOOKS).flatMap(([k, name]) => {
        const odds = { home: num(r[`${k}H`]), draw: num(r[`${k}D`]), away: num(r[`${k}A`]) };
        const [over, under] = [num(r[`${k}>2.5`]), num(r[`${k}<2.5`])];
        if (!(odds.home > 1 && odds.draw > 1 && odds.away > 1)) return [];
        return [{ name, odds, total: over > 1 && under > 1 ? { line: 2.5, over, under } : null }];
      }),
    }))
    .filter((f) => f.home && f.away && !Number.isNaN(f.date));
}

export const loadFixtures = async () => toFixtures((await getCsv('fixtures.csv')) ?? []);

export { DAY };
