// Keeps the last prediction made before each kick-off, then checks it against the result.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { betWon } from './picks.js';

const KEEP = 400 * 86_400_000;

export class Tracker {
  #file;
  #items = {};
  #saving = Promise.resolve();
  #dirty = false;

  constructor(file) { this.#file = file; }

  async load() {
    let text;
    try { text = await readFile(this.#file, 'utf8'); } catch { return; } // first run
    try {
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && !Array.isArray(data)) this.#items = data;
    } catch {
      // Keep the damaged file for inspection instead of silently overwriting it.
      await rename(this.#file, `${this.#file}.damaged-${Date.now()}`).catch(() => {});
    }
  }

  get(id) { return this.#items[id] ?? null; }

  record(match, prediction, now = Date.now()) {
    if (match.state !== 'pre' || match.off || now >= match.date) return; // never after kick-off
    const p = [prediction.pHome, prediction.pDraw, prediction.pAway];
    const { bets, single } = this.#items[match.id] ?? {};
    this.#items[match.id] = {
      date: match.date, slug: match.slug, home: match.home.name, away: match.away.name,
      p: p.map((x) => +x.toFixed(4)), over25: +prediction.over25.toFixed(4), btts: +prediction.btts.toFixed(4),
      score: prediction.score, source: prediction.source, at: now,
      ...(bets && { bets }), ...(single && { single }),
    };
    this.#dirty = true;
  }

  /** Remembers the bets shown on the page, at the last price before kick-off. */
  recordBets(list, now = Date.now()) {
    for (const b of list) {
      const x = this.#items[b.id];
      if (!x || now >= b.date) continue;
      (x.bets ??= {})[b.key] = { range: b.range, price: b.price, p: +b.p.toFixed(4) };
      this.#dirty = true;
    }
  }

  /** The one bet chosen for a match, kept to be shown with its outcome after kick-off. */
  recordSingle(b, now = Date.now()) {
    const x = this.#items[b.id];
    if (!x || now >= b.date) return;
    x.single = { key: b.key, text: b.text, price: b.price, book: b.book, p: +b.p.toFixed(4) };
    this.#dirty = true;
  }

  needsReport(id) { const x = this.#items[id]; return [...Object.keys(x?.bets ?? {}), x?.single?.key ?? ''].some((k) => k.startsWith('P:')); }

  settle(match, report = null) {
    const x = this.#items[match.id];
    if (!x || x.result || match.state !== 'post') return;
    if (match.fullTime && match.home.score !== null && match.away.score !== null) {
      x.result = [match.home.score, match.away.score];
      for (const [key, b] of Object.entries(x.bets ?? {})) b.won = betWon(key, ...x.result, report); // null: stake returned
      if (x.single) x.single.won = betWon(x.single.key, ...x.result, report);
    } else x.result = 'void'; // extra time, penalties or abandoned: no comparable 90-minute score
    this.#dirty = true;
  }

  /** Matches still waiting for a result. */
  pending(now = Date.now()) {
    return Object.entries(this.#items).filter(([, x]) => !x.result && x.date < now).map(([id, x]) => ({ id, ...x }));
  }

  summary() {
    const done = Object.values(this.#items).filter((x) => Array.isArray(x.result));
    let hits = 0, expected = 0, exact = 0, over = 0;
    for (const x of done) {
      const [h, a] = x.result;
      const o = h > a ? 0 : h === a ? 1 : 2;
      const top = Math.max(...x.p);
      if (x.p.indexOf(top) === o) hits++;
      expected += top;
      if (x.score === `${h}-${a}`) exact++;
      if ((x.over25 >= 0.5) === (h + a > 2)) over++;
    }
    const bets = {};
    for (const b of done.flatMap((x) => [...Object.values(x.bets ?? {}), ...(x.single ? [{ ...x.single, range: 'single' }] : [])])) {
      if (b.won === null || b.won === undefined) continue;
      const t = (bets[b.range] ??= { n: 0, hits: 0, expected: 0, profit: 0 });
      t.n++;
      if (b.won) t.hits++;
      t.expected += b.p;
      t.profit += b.won ? b.price - 1 : -1;
    }
    const recent = done.sort((a, b) => b.date - a.date).slice(0, 12);
    return { n: done.length, hits, expected, exact, over, bets, recent };
  }

  save() {
    if (!this.#dirty) return this.#saving;
    this.#dirty = false;
    for (const [id, x] of Object.entries(this.#items)) if (Date.now() - x.date > KEEP) delete this.#items[id];
    const text = JSON.stringify(this.#items);
    this.#saving = this.#saving.then(async () => {
      await mkdir(dirname(this.#file), { recursive: true });
      const tmp = `${this.#file}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, this.#file); // so a crash can never leave half a file
    }).catch((e) => { this.#dirty = true; console.error('Could not save predictions:', e.message); });
    return this.#saving;
  }
}
