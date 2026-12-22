// Turns what people type ("Man Utd v Spurs") into the team names used in the data.

import { normalise } from './data.js';

// Common name -> name in the feed, for names that simple matching would miss.
const ALIASES = {
  'inter milan': 'Inter', internazionale: 'Inter', 'ac milan': 'Milan', juve: 'Juventus', 'hellas verona': 'Verona',
  'as roma': 'Roma', 'ssc napoli': 'Napoli', naples: 'Napoli',
  'man utd': 'Man United', 'manchester united': 'Man United', 'manchester utd': 'Man United', 'manchester city': 'Man City',
  spurs: 'Tottenham', 'nottingham forest': "Nott'm Forest", 'nottm forest': "Nott'm Forest", forest: "Nott'm Forest",
  wolverhampton: 'Wolves', 'sheffield utd': 'Sheffield United', 'sheffield wednesday': 'Sheffield Weds',
  'atletico madrid': 'Ath Madrid', atletico: 'Ath Madrid', 'athletic bilbao': 'Ath Bilbao', 'athletic club': 'Ath Bilbao',
  athletic: 'Ath Bilbao', bilbao: 'Ath Bilbao', barca: 'Barcelona', 'real betis': 'Betis', 'real sociedad': 'Sociedad',
  'celta vigo': 'Celta', 'rayo vallecano': 'Vallecano', rayo: 'Vallecano', espanyol: 'Espanol',
  'deportivo la coruna': 'La Coruna', 'racing santander': 'Santander',
  psg: 'Paris SG', 'paris saint germain': 'Paris SG', 'saint etienne': 'St Etienne', om: 'Marseille', ol: 'Lyon',
  bayern: 'Bayern Munich', 'bayern munchen': 'Bayern Munich', bvb: 'Dortmund', 'borussia dortmund': 'Dortmund',
  'bayer leverkusen': 'Leverkusen', gladbach: "M'gladbach", 'borussia monchengladbach': "M'gladbach",
  monchengladbach: "M'gladbach", 'eintracht frankfurt': 'Ein Frankfurt', frankfurt: 'Ein Frankfurt',
  cologne: 'FC Koln', koln: 'FC Koln', 'mainz 05': 'Mainz', 'hertha berlin': 'Hertha',
  'sporting lisbon': 'Sp Lisbon', 'sporting cp': 'Sp Lisbon', sporting: 'Sp Lisbon', 'sporting braga': 'Sp Braga',
  braga: 'Sp Braga', psv: 'PSV Eindhoven', 'az alkmaar': 'AZ Alkmaar', nijmegen: 'Nijmegen', nec: 'Nijmegen',
  'stade rennais': 'Rennes', 'fc cologne': 'FC Koln', 'academico de viseu': 'Academico Viseu', deportivo: 'La Coruna',
  'queens park rangers': 'QPR', 'west bromwich albion': 'West Brom', 'wolverhampton wanderers': 'Wolves',
  'fortuna sittard': 'For Sittard', hsv: 'Hamburg', 'hamburger sv': 'Hamburg',
};

/** Edit distance where swapping two neighbouring letters counts as one mistake. */
function distance(a, b) {
  const d = [Array.from({ length: b.length + 1 }, (_, i) => i)];
  for (let i = 1; i <= a.length; i++) {
    d.push([i]);
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** Returns { score, matches }: lower scores are surer; more than one match means ambiguous. */
export function findTeam(text, teams) {
  const q = normalise(text);
  const none = { score: Infinity, matches: [] };
  if (!q) return none;
  const exact = teams.filter((t) => normalise(t) === q);
  if (exact.length) return { score: 0, matches: exact };
  if (Object.hasOwn(ALIASES, q) && teams.includes(ALIASES[q])) return { score: 0, matches: [ALIASES[q]] };
  if (q.length < 3) return none;
  // The whole team name inside the query ("Bologna FC"), or the query starting a word of it ("Bourne").
  const inside = teams.filter((t) => ` ${q} `.includes(` ${normalise(t)} `));
  if (inside.length) return { score: 1, matches: inside };
  const partial = teams.filter((t) => ` ${normalise(t)}`.includes(` ${q}`));
  if (partial.length) return { score: 1, matches: partial };
  // Typos: one edit for short names, two for longer ones.
  const allowed = q.length >= 8 ? 2 : q.length >= 5 ? 1 : 0;
  const near = teams.map((t) => [distance(q, normalise(t)), t]).filter(([d]) => d <= allowed);
  if (!near.length) return none;
  const d = Math.min(...near.map((x) => x[0]));
  return { score: 1 + d, matches: near.filter((x) => x[0] === d).map((x) => x[1]) };
}

/** Every way of reading `text` as "home, away". */
export function splitMatch(text) {
  const parts = text.trim().split(/\s+(?:vs?\.?|contro|-|–|—)\s+|\s*,\s*/i);
  if (parts.length === 2 && parts[0] && parts[1]) return [parts];
  if (parts.length !== 1) return [];
  const words = text.trim().split(/\s+/);
  return words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
}
