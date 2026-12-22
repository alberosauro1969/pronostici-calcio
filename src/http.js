// Polite downloading: timeouts, retries, few requests at once, and short-term caching.

const LIMITS = { 'news.google.com': 2 };
const queues = new Map();

async function withSlot(host, work) {
  let q = queues.get(host);
  if (!q) queues.set(host, (q = { active: 0, waiting: [], max: LIMITS[host] ?? 6 }));
  if (q.active >= q.max) await new Promise((r) => q.waiting.push(r));
  else q.active++;
  try {
    return await work();
  } finally {
    const next = q.waiting.shift();
    if (next) next(); // hand the slot over directly
    else q.active--;
  }
}

export async function getText(url, { tries = 3, timeout = 20_000 } = {}) {
  const { host } = new URL(url);
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const { status, text } = await withSlot(host, async () => {
        const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
        return { status: res.status, text: await res.text() };
      });
      if (status === 404) return null;
      if (status === 200) return text;
      problem = new Error(`${host} answered with error ${status}`);
      if (status < 500 && status !== 429) throw Object.assign(problem, { final: true });
    } catch (e) {
      if (e.final) throw e;
      problem ??= new Error(`could not reach ${host}`);
    }
    if (attempt >= tries) throw problem;
    await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
  }
}

export async function getJson(url, options) {
  const text = await getText(url, options);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${new URL(url).host} sent something unreadable`);
  }
}

/** Remembers results for a while; if a refresh fails, keeps serving the last good copy. */
export class Cache {
  #items = new Map();

  get(key, ttl, load) {
    const now = Date.now();
    const hit = this.#items.get(key);
    if (hit?.pending) return hit.pending;
    if (hit && now - hit.at < ttl) return Promise.resolve(hit.value);
    const pending = Promise.resolve().then(load).then(
      (value) => { this.#items.set(key, { at: Date.now(), value }); return value; },
      (error) => {
        if (hit && Date.now() - hit.goodAt() < 6 * 3_600_000) {
          // Try again in a minute rather than hammering a source that is down.
          this.#items.set(key, { ...hit, at: Date.now() - ttl + 60_000, goodAt: hit.goodAt });
          return hit.value;
        }
        this.#items.delete(key);
        throw error;
      },
    );
    if (hit) hit.goodAt ??= ((at) => () => at)(hit.at);
    this.#items.set(key, { ...hit, pending });
    if (this.#items.size > 3000) this.#items.delete(this.#items.keys().next().value);
    return pending;
  }
}
