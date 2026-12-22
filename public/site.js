// Used only by the website, where there is no server: reads the files made by src/site.js and
// keeps the visitor's bookmaker and typed-in odds in their own browser.

import { InputError, parseManual, predictionFrom, slim } from './lib/choice.js';

const KEY = 'football-choices';
const STALE = 3 * 3_600_000;
const BOOKS = ['Bet365', 'DraftKings'];

function choices() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY));
    return { bookmaker: BOOKS.includes(c?.bookmaker) ? c.bookmaker : 'auto', manual: c?.manual ?? {} };
  } catch { return { bookmaker: 'auto', manual: {} }; }
}

function save(c) {
  for (const [id, m] of Object.entries(c.manual)) if (m.kickoff < Date.now() - 7 * 86_400_000) delete c.manual[id];
  localStorage.setItem(KEY, JSON.stringify(c));
}

async function load(path, missing) {
  let res;
  try { res = await fetch(path, { cache: 'no-cache' }); } catch { throw new Error('No connection. Trying again in a minute.'); }
  if (res.status === 404) throw new Error(missing);
  if (!res.ok) throw new Error('The data could not be loaded. Trying again in a minute.');
  return res.json();
}

const list = () => load('data/matches.json', 'The predictions have not been published yet.');

/** Repeats the prediction with this visitor's choices. After kick-off nothing changes any more. */
function personal(m, model) {
  const c = choices();
  const manual = c.manual[m.id] ?? null;
  if (m.state !== 'pre' || m.date <= Date.now() || (!manual && c.bookmaker === 'auto')) return m.prediction;
  return predictionFrom(m.books ?? [], model, { manual, bookmaker: c.bookmaker }) ?? m.prediction;
}

async function matches() {
  const d = await list();
  for (const m of d.matches) m.prediction = slim(personal(m, null));
  if (Date.now() - d.updated > STALE) d.problems.push(`the last update was ${new Date(d.updated).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`);
  d.settings.bookmaker = choices().bookmaker;
  return d;
}

async function match(slug, id) {
  const d = await load(`data/match/${slug}/${id}.json`, 'The analysis of this match is not available. Try again after the next update.');
  d.prediction = personal(d, d.model);
  d.manual = choices().manual[id] ?? null;
  return d;
}

async function setManual({ id, odds }) {
  const c = choices();
  if (odds) {
    const m = (await list()).matches.find((x) => x.id === id);
    if (!m) throw new InputError('That match is no longer listed.');
    if (m.state !== 'pre' || m.date <= Date.now()) throw new InputError('This match has already started.');
    c.manual[id] = { ...parseManual(odds), kickoff: m.date };
  } else delete c.manual[id];
  save(c);
}

window.siteApi = async (path, body) => {
  if (path === '/api/matches') return matches();
  if (path === '/api/bookmaker') { save({ ...choices(), bookmaker: body.name }); return { ok: true }; }
  if (path === '/api/manual') { await setManual(body); return { ok: true }; }
  const [, slug, id] = /^\/api\/match\/([\w.]+)\/(\d+)$/.exec(path);
  return match(slug, id);
};
