// Writes the app as plain files, so it can be published as a free website (GitHub Pages).

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RANGES, WIDE } from './picks.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const LIB = ['choice.js', 'odds.js', 'model.js', 'data.js']; // also run in the browser
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://site.api.espn.com; img-src 'self' https://a.espncdn.com data:; base-uri 'none'; form-action 'none'";

/** What is wrong with the list about to be published. Publishing nothing keeps the last good version online. */
export function faults(d) {
  const out = [];
  const chance = (p) => p > 0 && p < 1;
  if (!d.matches.length && d.problems.length) out.push(`no matches (${d.problems[0]})`);
  if (new Set(d.matches.map((m) => m.id)).size !== d.matches.length) out.push('a match is listed twice');
  for (const m of d.matches) {
    const p = m.prediction;
    if (!m.home?.name || !m.away?.name || !Number.isFinite(m.date)) out.push(`match ${m.id} has no teams or date`);
    if (p && !([p.pHome, p.pDraw, p.pAway].every(chance) && Math.abs(p.pHome + p.pDraw + p.pAway - 1) < 0.01)) out.push(`match ${m.id} has impossible percentages`);
    const s = m.single;
    if (s && !(s.price >= WIDE[0] - 0.011 && s.price <= WIDE[1] + 0.001 && chance(s.p))) out.push(`the pick of match ${m.id} has impossible odds`);
  }
  for (const [name, [low, high]] of Object.entries(RANGES)) {
    for (const x of [...d.picks[name].top, ...d.picks[name].players]) {
      if (!(x.price >= low - 0.011 && x.price <= high + 0.001 && chance(x.p))) out.push(`"${x.text}" does not belong in ${name}`);
    }
  }
  return out;
}

export async function buildSite(engine, out, { log = console.log } = {}) {
  await engine.start();
  await engine.tick(); // refresh odds, save predictions, check results
  const { matches } = await engine.list();
  await rm(join(out, 'data'), { recursive: true, force: true });

  const save = async (file, value) => {
    await mkdir(dirname(join(out, file)), { recursive: true });
    await writeFile(join(out, file), JSON.stringify(value));
  };

  const queue = [...matches];
  let done = 0;
  let failed = 0;
  const work = async () => {
    for (let m; (m = queue.shift());) {
      try {
        const d = await engine.detail(m.slug, m.id);
        if (!d) throw new Error('no longer listed');
        await save(`data/match/${m.slug}/${m.id}.json`, d);
        done++;
      } catch (e) {
        failed++;
        log(`Skipped ${m.home.name} - ${m.away.name}: ${e.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  if (failed > matches.length / 2) throw new Error(`${failed} of ${matches.length} matches could not be analysed, so nothing was published.`);

  // Last, so it includes every bookmaker found while reading the matches.
  const list = await engine.list({ withBooks: true });
  const wrong = faults(list);
  if (wrong.length) throw new Error(`Nothing was published: ${wrong.slice(0, 5).join('; ')}.`);
  await save('data/matches.json', list);
  await engine.flush();

  for (const f of ['app.js', 'style.css', 'site.js']) await cp(join(root, 'public', f), join(out, f));
  for (const f of LIB) await cp(join(root, 'src', f), join(out, 'lib', f));
  const html = await readFile(join(root, 'public', 'index.html'), 'utf8');
  await writeFile(join(out, 'index.html'), html
    .replace('<title>', `<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n<meta name="robots" content="noindex">\n<title>`)
    .replace('<script src="app.js"></script>', '<script type="module" src="site.js"></script>\n<script type="module" src="app.js"></script>'));
  return { done, failed };
}
