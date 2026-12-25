// Which odds a prediction is based on. Runs in the app and, for the website, in the browser,
// so it must not use anything that only exists in Node.js.

import { bestGroup, implied, pickScore, predictFromOdds } from './odds.js';

export class InputError extends Error {}

const price = (v, label) => {
  // Accept the Italian decimal comma: "2,45".
  const n = Number(String(v ?? '').trim().replace(',', '.'));
  if (!(n > 1 && n <= 1000)) throw new InputError(`${label}: enter decimal odds above 1, like 2.45`);
  return n;
};

export function parseManual(body) {
  const odds = { home: price(body.home, 'Home win'), draw: price(body.draw, 'Draw'), away: price(body.away, 'Away win') };
  if (!implied([odds.home, odds.draw, odds.away])) {
    throw new InputError("These three odds don't fit together. Check that they are for the same match: 1, X and 2.");
  }
  const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  let total = null;
  if (has(body.over) || has(body.under)) {
    total = { line: 2.5, over: price(body.over, 'Over 2.5'), under: price(body.under, 'Under 2.5') };
    if (!implied([total.over, total.under])) throw new InputError("The over and under 2.5 odds don't fit together.");
  }
  const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30) || 'My odds';
  return { name, odds, total };
}

/** Which odds to use: typed-in ones first, then the chosen bookmaker, then an average. */
export function chooseOdds(books, { manual = null, bookmaker = 'auto' } = {}) {
  const live = books.filter((b) => b.live);
  const anyTotal = [...live, ...books].find((b) => b.total)?.total ?? null;
  if (manual) return { list: [manual.odds], total: manual.total ?? anyTotal, label: manual.name, kind: 'manual' };
  const wanted = books.find((b) => b.name === bookmaker);
  if (wanted) return { list: [wanted.odds], total: wanted.total ?? anyTotal, label: wanted.name, kind: 'chosen' };
  const missing = bookmaker !== 'auto' ? bookmaker : null;
  if (live.length) return { list: live.map((b) => b.odds), total: anyTotal, label: live.map((b) => b.name).join(' + '), kind: 'auto', missing };
  const avg = books.find((b) => b.name === 'Market average') ?? books[0];
  if (avg) return { list: [avg.odds], total: avg.total ?? anyTotal, label: avg.name, kind: 'auto', missing };
  return null;
}

/** The final prediction: from odds if there are any, otherwise from past results, otherwise null. */
export function predictionFrom(books, model, choices) {
  const choice = chooseOdds(books, choices);
  const p = choice && predictFromOdds(choice.list, choice.total);
  let prediction = null;
  if (p) prediction = { ...p, source: 'odds', label: choice.label, kind: choice.kind, missing: choice.missing ?? null };
  else if (model) prediction = { ...model, source: 'model', label: 'Team analysis only', kind: 'model', missing: null };
  if (prediction) Object.assign(prediction, { score: pickScore(prediction), group: bestGroup(prediction) });
  return prediction;
}

export const slim = (p) => p && {
  pHome: p.pHome, pDraw: p.pDraw, pAway: p.pAway, over25: p.over25, btts: p.btts,
  score: p.score, source: p.source, label: p.label, missing: p.missing,
};
