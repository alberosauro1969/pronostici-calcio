// Writes the app as plain files, so it can be published as a free website (GitHub Pages).

import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const LIB = ['choice.js', 'odds.js', 'model.js', 'data.js']; // also run in the browser
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://site.api.espn.com; img-src 'self' https://a.espncdn.com data:; base-uri 'none'; form-action 'none'";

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
  if (matches.length && !done) throw new Error('No match could be analysed, so nothing was published.');

  // Last, so it includes every bookmaker found while reading the matches.
  await save('data/matches.json', await engine.list({ withBooks: true }));
  await engine.flush();

  for (const f of ['app.js', 'style.css', 'site.js']) await cp(join(root, 'public', f), join(out, f));
  for (const f of LIB) await cp(join(root, 'src', f), join(out, 'lib', f));
  const html = await readFile(join(root, 'public', 'index.html'), 'utf8');
  await writeFile(join(out, 'index.html'), html
    .replace('<title>', `<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n<meta name="robots" content="noindex">\n<title>`)
    .replace('<script src="app.js"></script>', '<script type="module" src="site.js"></script>\n<script type="module" src="app.js"></script>'));
  return { done, failed };
}
