// Picks the bets most likely to come in, and says what odds would make them worth taking.
//
// Tested on 4,248 matches (August 2024 to December 2026, five big leagues): picks said to have a 76%
// chance came in 76% of the time. Keeping only picks that team statistics agree with did not
// help, so statistics are shown as background and do not change the order.

const MARKETS = [
  { key: '1', p: (x) => x.pHome, won: (h, a) => h > a, text: (H) => `${H} to win` },
  { key: 'X', p: (x) => x.pDraw, won: (h, a) => h === a, text: () => 'Draw' },
  { key: '2', p: (x) => x.pAway, won: (h, a) => h < a, text: (H, A) => `${A} to win` },
  { key: '1X', p: (x) => x.pHome + x.pDraw, won: (h, a) => h >= a, text: (H) => `${H} win or draw` },
  { key: 'X2', p: (x) => x.pAway + x.pDraw, won: (h, a) => h <= a, text: (H, A) => `${A} win or draw` },
  { key: '12', p: (x) => x.pHome + x.pAway, won: (h, a) => h !== a, text: () => 'No draw' },
  { key: 'O1.5', p: (x) => x.over15, won: (h, a) => h + a > 1, text: () => 'Over 1.5 goals' },
  { key: 'O2.5', p: (x) => x.over25, won: (h, a) => h + a > 2, text: () => 'Over 2.5 goals' },
  { key: 'U2.5', p: (x) => 1 - x.over25, won: (h, a) => h + a < 3, text: () => 'Under 2.5 goals' },
  { key: 'U3.5', p: (x) => 1 - x.over35, won: (h, a) => h + a < 4, text: () => 'Under 3.5 goals' },
  { key: 'GG', p: (x) => x.btts, won: (h, a) => h > 0 && a > 0, text: () => 'Both teams to score' },
  { key: 'NG', p: (x) => 1 - x.btts, won: (h, a) => h === 0 || a === 0, text: () => 'Not both teams to score' },
];
const BY_KEY = Object.fromEntries(MARKETS.map((m) => [m.key, m]));

// Above 80% the odds are too short to be of interest.
const SAFE = [0.6, 0.8];
const BOLD = [0.5, 0.62];

export const pickWon = (key, h, a) => BY_KEY[key].won(h, a);

const likeliest = (prediction, [lo, hi], skip) => MARKETS
  .map((m) => ({ key: m.key, p: m.p(prediction) }))
  .filter((x) => x.p >= lo && x.p <= hi && x.key !== skip)
  .sort((a, b) => b.p - a.p)[0] ?? null;

/** The safest pick and a bolder one for a match, or null. Only odds are reliable enough for this. */
export function picksFor(prediction) {
  if (prediction?.source !== 'odds' || prediction.over15 === undefined) return null;
  const safe = likeliest(prediction, SAFE);
  return { safe, bold: likeliest(prediction, BOLD, safe?.key) };
}

const n1 = (x) => x.toFixed(1);
const pct = (x) => `${Math.round(x * 100)}%`;

/** What the season's statistics say about a pick. */
export function background(key, match, { home, away, homeVenue, awayVenue, model }) {
  const out = [];
  const H = match.home.name;
  const A = match.away.name;
  if (model) out.push(`Past results alone give it ${pct(BY_KEY[key].p(model))}`);
  if (home && away) {
    if (['1', 'X', '2', '1X', 'X2', '12'].includes(key)) {
      if (!match.neutral && homeVenue?.played >= 4 && awayVenue?.played >= 4) out.push(`${H} won ${pct(homeVenue.wins)} at home, ${A} ${pct(awayVenue.wins)} away`);
      out.push(`Points per match: ${n1(home.points)} and ${n1(away.points)}`);
    } else if (key === 'GG' || key === 'NG') out.push(`Both teams scored in ${pct(home.btts)} of ${H} matches and ${pct(away.btts)} of ${A} matches`);
    else out.push(`Goals per match: ${n1(home.scored + home.conceded)} with ${H}, ${n1(away.scored + away.conceded)} with ${A}`);
  }
  return out;
}

export function describe(pick, match, prediction, { snai = null, stats = {} } = {}) {
  const price = snai?.prices[pick.key] ?? null;
  return {
    id: match.id, slug: match.slug, date: match.date, key: pick.key, p: pick.p, basis: prediction.label,
    text: BY_KEY[pick.key].text(match.home.name, match.away.name),
    minOdds: Math.ceil(100 / pick.p) / 100, // lower odds than this lose money in the long run
    // Comparing Snai with itself would say nothing.
    snai: price && prediction.label !== 'Snai' ? { price, value: pick.p * price - 1, at: snai.at } : null,
    background: background(pick.key, match, stats),
  };
}

/** The best of the coming days: the nearest days first, more only if there are too few. */
export function bestPicks(all, now = Date.now(), { size = 6 } = {}) {
  const choose = (kind) => {
    let list = [];
    for (const days of [2, 4, 7]) {
      list = all.filter((x) => x[kind] && x[kind].date > now && x[kind].date < now + days * 86_400_000).map((x) => x[kind]);
      if (list.length >= size) break;
    }
    return list.sort((a, b) => b.p - a.p).slice(0, size).sort((a, b) => a.date - b.date);
  };
  return { safe: choose('safe'), bold: choose('bold') };
}
