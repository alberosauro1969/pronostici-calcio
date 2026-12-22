// The user's choices: which bookmaker to use, and odds they typed in themselves.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export { InputError, parseManual } from './choice.js';

export class Settings {
  #file;
  #data = { bookmaker: 'auto', manual: {} };
  #saving = Promise.resolve();

  constructor(file) { this.#file = file; }

  async load() {
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8'));
      if (typeof j?.bookmaker === 'string') this.#data.bookmaker = j.bookmaker;
      if (j?.manual && typeof j.manual === 'object') this.#data.manual = j.manual;
    } catch { /* first run, or unreadable: start from the defaults */ }
  }

  get bookmaker() { return this.#data.bookmaker; }
  manual(id) { return this.#data.manual[id] ?? null; }

  setBookmaker(name) { this.#data.bookmaker = name; return this.#save(); }

  setManual(id, value, kickoff) {
    if (value) this.#data.manual[id] = { ...value, kickoff };
    else delete this.#data.manual[id];
    return this.#save();
  }

  #save() {
    for (const [id, m] of Object.entries(this.#data.manual)) if (m.kickoff < Date.now() - 7 * 86_400_000) delete this.#data.manual[id];
    const text = JSON.stringify(this.#data, null, 2);
    const write = this.#saving.then(async () => {
      await mkdir(dirname(this.#file), { recursive: true });
      await writeFile(`${this.#file}.tmp`, text);
      await rename(`${this.#file}.tmp`, this.#file);
    });
    this.#saving = write.catch(() => {});
    return write;
  }
}
