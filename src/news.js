// Pre-match news: headlines about each team, plus the Premier League's official injury notes.

import { normalise } from './data.js';
import { Cache, getJson, getText } from './http.js';

const MIN = 60_000;
const DAY = 86_400_000;

// Search settings and vocabulary per language. Words are matched at the start of a word,
// after accents are removed.
const LANGS = {
  it: { gl: 'IT', sport: 'calcio', team: 'infortunati OR indisponibili OR squalificati OR formazioni' },
  en: { gl: 'GB', sport: 'football', team: 'injury OR "team news" OR suspended OR lineup' },
  es: { gl: 'ES', sport: 'futbol', team: 'lesionados OR bajas OR sancionados OR alineacion' },
  de: { gl: 'DE', sport: 'fussball', team: 'verletzt OR ausfall OR gesperrt OR aufstellung' },
  fr: { gl: 'FR', sport: 'football', team: 'blessés OR absents OR suspendus OR composition' },
  nl: { gl: 'NL', sport: 'voetbal', team: 'geblesseerd OR geschorst OR opstelling' },
  pt: { gl: 'PT', sport: 'futebol', team: 'lesionados OR ausências OR castigados OR onze' },
};

const TOPICS = [
  ['injury', 'infortun indisponibil lesion stiramento operazione injur sidelined ruled hamstring surgery knock doubtful lesionad baja bajas rotura verletz ausfall fallt kreuzband muskel bless forfait absent geblesseerd blessure lesao lesionado ausencia'],
  ['suspension', 'squalific espuls suspend suspens banned ban sancionad expuls gesperrt sperre rotsperre geschorst schorsing castigad expulso'],
  ['return', 'recuper rientr torna tornare tornato return fit comeback recovered regresa vuelve reaparec zuruck ruckkehr retour revient terug regressa'],
  ['lineup', 'formazion convocat lineup lineups squad starting alineacion once convocator aufstellung kader compo composition groupe opstelling selectie onze convocado'],
  ['coach', 'allenator esoner manager sacked coach entrenador destitu trainer entlass entraineur treinador'],
].map(([topic, words]) => [topic, new RegExp(`\\b(?:${words.split(' ').join('|')})`)]);
// Short words that must match exactly, or "band" would count as "ban".
const EXACT = new Set(['ban', 'fit', 'once', 'baja', 'compo', 'torna', 'absent', 'coach', 'squad']);
for (const t of TOPICS) {
  t[1] = new RegExp(t[1].source.replace(/\(\?:(.*)\)$/, (_, list) =>
    `(?:${list.split('|').map((w) => (EXACT.has(w) ? `${w}\\b` : w)).join('|')})`));
}

const NOISE = /\b(?:pronostic|scommess|quote|quota|bonus|betting|bet|odds|tips|dove vedere|dove vederla|streaming|where to watch|how to watch|tv channel|live stream|donde ver|dónde ver|cuotas|wettquoten|wett tipp|ou voir|cotes|fantacalcio|fantasy|fpl|onde ver|onde assistir|palpite|rugby|rhinos|basket|basketball|volley|handball|hockey|femminile|women|womens|femenino|feminines|frauen|feminino|vrouwen|primavera|under 19|under 21|under 23|u19|u21|u23|u18|bk inter|resoconto partita)\b/;

// Clubs share names with cities, so local news about accidents and crime has to go.
const CITY = /\b(?:accident|incident[ei]\b|crash|police|polic|polizia|carabinier|guardia civil|polizei|bus|tram|tramway|train|treno|voiture|autovia|autopista|tribunal|court|sentence|jailed|prison|carcere|drugs|droga|stabb|murder|omicid|homicid|asesin|meurtre|incendi|feuerwehr|unfall|pompier|manifestant|interpellation|arrest|sciopero|greve|huelga|streik|volontari|hopital|krankenhaus)/;

/** "Statistics 2017-2018" pages keep reappearing in news searches. */
function oldSeason(title, now) {
  const m = /\b(20\d\d)\s?[-/–]\s?(?:20)?\d\d\b/.exec(title);
  const d = new Date(now);
  return m !== null && +m[1] < d.getUTCFullYear() - (d.getUTCMonth() < 6 ? 1 : 0);
}

export function topics(headline) {
  const t = normalise(headline);
  return TOPICS.filter(([, re]) => re.test(t)).map(([name]) => name);
}

function decode(s) {
  const once = (x) => x
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
  return once(once(s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))).replace(/\s+/g, ' ').trim();
}
const safeChar = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');

export function parseRss(xml) {
  return (xml?.match(/<item\b[\s\S]*?<\/item>/g) ?? []).flatMap((item) => {
    const tag = (n) => new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`).exec(item)?.[1] ?? '';
    const source = decode(tag('source'));
    let title = decode(tag('title'));
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -source.length - 3);
    const link = decode(tag('link'));
    const date = Date.parse(decode(tag('pubDate')));
    return title && /^https?:\/\//.test(link) && Number.isFinite(date) ? [{ title, link, source, date }] : [];
  });
}

// Newspapers' names for clubs, where they differ from the fixture list.
const PRESS_NAMES = {
  Internazionale: 'Inter', 'AC Milan': 'Milan', 'AS Roma': 'Roma', 'Hellas Verona': 'Verona', 'Paris Saint-Germain': 'PSG',
  'Bayern Munich': 'Bayern', 'Borussia Mönchengladbach': 'Gladbach', 'FC Cologne': 'Köln', 'Stade Rennais': 'Rennes',
  'Tottenham Hotspur': 'Tottenham', 'Brighton & Hove Albion': 'Brighton', 'Wolverhampton Wanderers': 'Wolves', 'AFC Bournemouth': 'Bournemouth',
  'Sporting CP': 'Sporting', 'Athletic Club': 'Athletic', 'Bayer Leverkusen': 'Leverkusen', 'Borussia Dortmund': 'Dortmund',
  'Manchester United': 'Man Utd', 'Manchester City': 'Man City', 'US Avellino': 'Avellino', 'Newcastle United': 'Newcastle',
  'West Ham United': 'West Ham', 'Leeds United': 'Leeds', 'FC Porto': 'Porto', 'FC Twente': 'Twente',
};
export const pressName = (fullName) => PRESS_NAMES[fullName] ?? fullName;

function mentions(text, name) {
  const n = normalise(name);
  return n.length > 1 && ` ${text} `.includes(` ${n} `);
}

const surname = (name) => {
  const parts = normalise(name).split(' ');
  const particle = parts.findIndex((p, i) => i > 0 && ['de', 'di', 'van', 'von', 'da', 'del', 'dos', 'el', 'le', 'la'].includes(p));
  return particle > 0 ? parts.slice(particle).join(' ') : parts.at(-1);
};

/** Tags headlines, links them to squad players and drops betting ads, repeats and other clubs. */
export function selectNews(items, team, squad, { now = Date.now(), lastMatch = 0 } = {}) {
  const names = [...new Set([team.fullName, team.name, pressName(team.fullName)])];
  const bySurname = new Map();
  for (const p of squad) {
    const s = surname(p.name);
    bySurname.set(s, bySurname.has(s) ? null : p); // shared surnames need the full name
  }
  const seen = new Set();
  return items
    .filter((n) => now - n.date < 6 * DAY && n.date < now + DAY)
    .sort((a, b) => b.date - a.date)
    .flatMap((n) => {
      const text = normalise(n.title);
      const key = text.split(' ').slice(0, 8).join(' ');
      if (NOISE.test(text) || seen.has(key)) return [];
      const aboutTeam = names.some((x) => mentions(text, x));
      const players = squad.filter((p) => mentions(text, p.name)
        || (aboutTeam && surname(p.name).length >= 4 && bySurname.get(surname(p.name)) === p && mentions(text, surname(p.name))));
      if (!aboutTeam && !players.length) return [];
      if (oldSeason(n.title, now) || (!players.length && CITY.test(text))) return [];
      const about = topics(n.title);
      if (about.includes('lineup') && n.date < lastMatch) return []; // line-ups of a match already played
      seen.add(key);
      return [{ ...n, topics: about, players: players.map((p) => p.name) }];
    });
}

/** Team news first, then everything else, newest first within each group. */
export function rankNews(items) {
  const weight = (n) => (n.topics.some((t) => t === 'injury' || t === 'suspension') ? 0 : n.topics.includes('lineup') || n.topics.includes('return') ? 1 : n.topics.includes('coach') ? 2 : 3);
  return [...items].sort((a, b) => weight(a) - weight(b) || b.date - a.date);
}

const FPL_STATUS = { i: 'injured', d: 'doubtful', s: 'suspended', n: 'unavailable' };

export function createNews({ text = getText, json = getJson } = {}) {
  const cache = new Cache();

  const search = (query, lang) => {
    const { gl } = LANGS[lang];
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${lang}&gl=${gl}&ceid=${gl}:${lang}`;
    return cache.get(url, 20 * MIN, async () => parseRss(await text(url)));
  };

  return {
    /** Headlines for one team. Throws only if every search failed. */
    async team(team, squad, lang = 'en', lastMatch = 0) {
      const name = pressName(team.fullName);
      const l = LANGS[lang] ?? LANGS.en;
      const results = await Promise.allSettled([
        search(`"${name}" ${l.sport} (${l.team}) when:5d`, lang),
        search(`"${name}" ${l.sport} when:3d`, lang),
      ]);
      if (results.every((r) => r.status === 'rejected')) throw results[0].reason;
      return selectNews(results.flatMap((r) => r.value ?? []), team, squad, { lastMatch });
    },

    /** Official Premier League availability notes, grouped by club name. */
    premierLeague: () =>
      cache.get('fpl', 30 * MIN, async () => {
        const j = await json('https://fantasy.premierleague.com/api/bootstrap-static/');
        const clubs = new Map((j?.teams ?? []).map((t) => [t.id, t.name]));
        const out = {};
        for (const p of j?.elements ?? []) {
          const status = FPL_STATUS[p.status];
          if (!status) continue;
          (out[clubs.get(p.team)] ??= []).push({
            name: `${p.first_name ?? ''} ${p.second_name ?? ''}`.trim(), short: p.web_name, status, note: p.news ?? '',
            chance: p.chance_of_playing_next_round ?? null, minutes: p.minutes ?? 0,
          });
        }
        return out;
      }),
  };
}
