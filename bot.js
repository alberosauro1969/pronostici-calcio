// Start with:  node bot.js            (or double-click start.bat)
// Accuracy:    node bot.js backtest
// Website:     node bot.js site       (writes the pages to the site folder)

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { backtest, formatBacktest } from './src/backtest.js';
import { findLeague, seasonStart } from './src/data.js';
import { createEngine } from './src/engine.js';
import { createApp } from './src/server.js';
import { buildSite } from './src/site.js';

const PORT = Number(process.env.PORT) || 3477;

function openBrowser(url) {
  if (process.argv.includes('--no-open')) return;
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function alreadyRunning(port) {
  try {
    const r = await fetch(`http://localhost:${port}/api/ping`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()).app === 'football-predictions';
  } catch { return false; }
}

async function listen(server) {
  for (let port = PORT; port < PORT + 10; port++) {
    server.listen(port, '127.0.0.1');
    try {
      await once(server, 'listening'); // rejects if the port is taken
      return port;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' && e.code !== 'EACCES') throw e;
      if (await alreadyRunning(port)) {
        console.log(`The app is already running: http://localhost:${port}`);
        openBrowser(`http://localhost:${port}`);
        return null;
      }
    }
  }
  throw new Error(`No free port between ${PORT} and ${PORT + 9}.`);
}

async function serve() {
  const engine = createEngine({ dataDir: fileURLToPath(new URL('./data/', import.meta.url)) });
  const server = createApp(engine, new URL('./public/', import.meta.url));
  await engine.start();
  const port = await listen(server);
  if (!port) return;
  process.on('unhandledRejection', (e) => console.error('Error:', e?.message ?? e)); // keep running
  console.log(`Football predictions: http://localhost:${port}`);
  console.log('Keep this window open while you use the app. Close it to stop.');
  openBrowser(`http://localhost:${port}`);

  const loop = async () => {
    try { await engine.tick(); } catch (e) { console.error('Update failed, will retry:', e.message); }
    setTimeout(loop, 120_000);
  };
  loop();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(s, async () => { await engine.flush(); process.exit(0); });
  }
}

async function site() {
  const started = Date.now();
  const engine = createEngine({ dataDir: fileURLToPath(new URL('./data/', import.meta.url)) });
  const { done, failed } = await buildSite(engine, fileURLToPath(new URL('./site/', import.meta.url)));
  console.log(`${done} matches written, ${failed} skipped, ${Math.round((Date.now() - started) / 1000)} seconds.`);
}

async function main([command, ...rest]) {
  if (command === 'site') return site();
  if (command !== 'backtest') return serve();
  const text = rest.join(' ');
  const code = text ? findLeague(text) : null;
  if (text && !code) throw new Error(`Unknown league: ${text}`);
  const y = seasonStart(new Date());
  console.log(formatBacktest(await backtest(code ? [code] : ['I1', 'E0', 'SP1', 'D1', 'F1'], [y - 1, y])));
}

main(process.argv.slice(2).filter((a) => !a.startsWith('--'))).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
