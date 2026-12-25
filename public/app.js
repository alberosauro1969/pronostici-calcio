'use strict';

const $ = (id) => document.getElementById(id);
let data = null;
let current = null; // { slug, id }
let draft = false; // true while the user is typing odds, so a refresh does not wipe them
let request = 0;
const VIEWS = ['matches', 'picks', 'risky', 'live'];
let view = 'matches';
const narrow = window.matchMedia('(max-width: 800px)'); // phones show one column at a time

/** Builds an element. Text is always inserted as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}

async function api(path, body) {
  if (window.siteApi) return window.siteApi(path, body); // the website has no server behind it
  let res;
  try {
    res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  } catch {
    throw new Error('The app is not running. Start it again with start.bat, then reload this page.');
  }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? 'Something went wrong.');
  return json;
}

const pct = (p) => `${Math.round(p * 100)}%`;
const dec = (x, d = 1) => (x === null || x === undefined ? '–' : x.toFixed(d));
const time = (m) => (m.timeKnown ? new Date(m.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : 'Time to be set');
const dayKey = (t) => new Date(t).toDateString();
function dayName(t) {
  const diff = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  const s = new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  return diff === 0 ? `Today, ${s}` : diff === 1 ? `Tomorrow, ${s}` : s;
}

/** Whole percentages that always add up to 100. */
function whole(p) {
  const raw = [p.pHome, p.pDraw, p.pAway].map((x) => x * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((a, b) => a + b);
  for (const i of [0, 1, 2].sort((a, b) => (raw[b] - out[b]) - (raw[a] - out[a]))) if (left-- > 0) out[i]++;
  return out;
}

function bar(m) {
  const n = whole(m.prediction);
  const text = `${m.home.name} ${n[0]}%, draw ${n[1]}%, ${m.away.name} ${n[2]}%`;
  return el('div', { class: 'bar', role: 'img', 'aria-label': text, title: text },
    ['home', 'draw', 'away'].map((c, i) => el('span', { class: c, style: `flex:${Math.max(n[i], 1)}` })));
}

function pickOf(m) {
  const p = m.prediction;
  const best = Math.max(p.pHome, p.pDraw, p.pAway);
  const shown = whole(p)[[p.pHome, p.pDraw, p.pAway].indexOf(best)];
  return { best, shown, text: best === p.pHome ? `${m.home.name} to win` : best === p.pAway ? `${m.away.name} to win` : 'Draw' };
}
const strength = (p) => (p >= 0.65 ? 'strong favourite' : p >= 0.5 ? 'favourite' : p >= 0.42 ? 'slight favourite' : 'very open match');
const result = (m) => (m.home.score !== null && m.away.score !== null ? `${m.home.score}-${m.away.score}` : '');

/* ---------- best picks ---------- */

const logo = (t) => (t.logo ? el('img', { src: t.logo, alt: '', loading: 'lazy', onerror: (e) => { e.target.style.visibility = 'hidden'; } }) : el('span', { class: 'nologo' }));

const priceNote = (x) => (x.value >= 0 ? ['good', 'Good price'] : x.value > -0.05 ? ['', 'Fair price'] : ['low', 'Low price']);
const pill = (tone, text) => el('span', { class: `pill ${tone}` }, text);

function pickCard({ x, m }) {
  return el('button', { class: 'pickcard', type: 'button', onclick: () => open(x.slug, x.id) },
    el('div', { class: 'top' }, el('b', {}, time(m)), el('span', {}, m.competition)),
    el('div', { class: 'pair' }, logo(m.home), el('span', {}, `${m.home.name} – ${m.away.name}`), logo(m.away)),
    betBody(x));
}

/** The bet, its odds and three quick signs: how likely, how good the price is, and what our analysis thinks. */
function betBody(x) {
  const done = x.won === true ? ['good', '✓ Came in'] : x.won === false ? ['low', '✗ Did not come in'] : x.won === null ? ['', 'Did not play: stake returned'] : null;
  return [
    el('div', { class: 'call' }, el('b', {}, x.text), el('span', { class: 'odds' }, el('strong', {}, dec(x.price, 2)), el('small', {}, x.book))),
    el('div', { class: 'pills' }, pill('main', `${pct(x.p)} likely`), done ? pill(...done) : x.value !== undefined && pill(...priceNote(x)),
      !done && x.own != null && pill(...(x.own < x.p - 0.07 ? ['low', 'Analysis has doubts'] : ['good', '✓ Analysis agrees'])))];
}

/** The bets still open, by kick-off time, under a heading for each day. */
function betDays(list) {
  const rows = list.map((x) => ({ x, m: data.matches.find((y) => y.id === x.id) }))
    .filter(({ m }) => m && m.state === 'pre' && m.date > Date.now())
    .sort((a, b) => a.m.date - b.m.date || b.x.value - a.x.value);
  return [...new Set(rows.map(({ m }) => dayKey(m.date)))].map((day) => {
    const group = rows.filter(({ m }) => dayKey(m.date) === day);
    return el('section', {}, el('h3', { class: 'betday' }, dayName(group[0].m.date)), el('div', { class: 'cards' }, group.map(pickCard)));
  });
}

const PAGES = {
  picks: {
    range: 'best', title: 'Best picks', text: 'The strongest bets of all matches, at odds from 1.30 to 1.60.', players: 'On single players',
    test: 'In a test on 735 past matches these match bets came in 69% of the time and roughly broke even. Player bets came in 64% of the time and lost about 8%.',
  },
  risky: {
    range: 'risky', title: 'Risky bets', text: 'Odds from 2.00 to 3.50. Expect most of these to lose.', players: 'On single players',
    test: 'In a test on 735 past matches about four in ten of these came in, and they lost about 5% overall. Above 3.50 the losses were much bigger, so those are left out.',
  },
};

function betsView(name) {
  const page = PAGES[name];
  const { top = [], players = [] } = data.picks?.[page.range] ?? {};
  const cards = (list, none) => { const days = betDays(list); return days.length ? days : el('p', { class: 'muted' }, none); };
  const r = data.accuracy.bets?.[page.range];
  return el('div', { class: 'inner page' },
    el('div', {}, el('h2', { class: 'title' }, page.title), el('p', { class: 'muted' }, page.text)),
    cards(top, 'Nothing in this range right now. Bets appear once bookmakers publish their odds.'),
    el('div', {}, el('h2', { class: 'title second' }, page.players), el('p', { class: 'muted' }, 'Regular starters only. Check the line-up first.')),
    cards(players, 'No player bets right now. Bookmakers publish them a few days before the match.'),
    r?.n > 0 && el('div', { class: 'tiles' }, el('div', {}, 'Came in so far', el('b', {}, `${r.hits} of ${r.n}`)), el('div', {}, 'Money staked', el('b', { class: r.profit >= 0 ? 'up' : 'down' }, `${r.profit >= 0 ? '+' : '−'}${dec(Math.abs(r.profit / r.n) * 100, 0)}%`))),
    el('section', { class: 'card' }, more('How are these chosen, and do they work?', el('p', { class: 'small' }, `${(data.picks?.compared ?? 0).toLocaleString('en-GB')} prices from Bet365 and DraftKings were compared, and the best value kept, one bet per match. “Good price” means the odds pay more than the risk is worth.`), el('p', { class: 'small' }, page.test))),
    el('p', { class: 'small muted' }, 'Odds change: check them before playing. 18+, only stake what you can afford to lose.'));
}

/* ---------- live scores ---------- */

const LIVE_URL = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard';
const live = new Map(); // the latest score of each match, straight from the source
let liveError = false;
let liveAt = null;

function readLive(e) {
  const c = e.competitions?.[0];
  const side = (w) => c?.competitors?.find((x) => x.homeAway === w);
  const [h, a] = [side('home'), side('away')];
  const type = e.status?.type;
  if (!h || !a || !type) return null;
  const started = type.state !== 'pre';
  const score = (x) => (started && x.score !== undefined && x.score !== '' ? Number(x.score) : null);
  const events = (c.details ?? []).filter((x) => (x.scoringPlay || x.redCard) && !x.shootout).map((x) => ({
    home: String(x.team?.id) === String(h.team?.id), red: !x.scoringPlay, minute: x.clock?.displayValue ?? '',
    name: `${x.athletesInvolved?.[0]?.shortName ?? x.athletesInvolved?.[0]?.displayName ?? (x.scoringPlay ? 'Goal' : 'Red card')}${x.ownGoal ? ' (own goal)' : x.penaltyKick && x.scoringPlay ? ' (pen.)' : ''}`,
  }));
  return {
    state: type.state, off: /POSTPONED|CANCELED|CANCELLED|ABANDONED|SUSPENDED/.test(type.name ?? ''), events, home: score(h), away: score(a),
    status: type.state === 'in' && !/^HT|half.?time/i.test(type.shortDetail ?? '') ? e.status.displayClock || type.shortDetail : type.shortDetail ?? '',
  };
}

/** Puts the current score into a match from the (older) published data. */
function withLive(m) {
  const x = live.get(m.id);
  if (!x || (x.state === 'pre' && m.state !== 'pre')) return m;
  return Object.assign(m, { state: x.state, off: x.off, status: x.status, home: { ...m.home, score: x.home }, away: { ...m.away, score: x.away } });
}

async function loadLive() {
  const now = Date.now();
  if (!data || !(view === 'live' || data.matches.some((m) => m.date < now && m.date > now - 4 * 36e5))) return;
  const day = (t) => new Date(t).toISOString().slice(0, 10).replaceAll('-', '');
  try {
    // Days are counted in American time at the source, so ask for the days around now.
    const lists = await Promise.all([...new Set([day(now - 12 * 36e5), day(now)])].map(async (d) => {
      const res = await fetch(`${LIVE_URL}?dates=${d}&limit=500`, { signal: AbortSignal.timeout(15_000), referrerPolicy: 'no-referrer' });
      if (!res.ok) throw new Error('live scores');
      return (await res.json()).events ?? [];
    }));
    const known = new Set(data.matches.map((m) => m.id));
    for (const e of lists.flat()) if (known.has(String(e.id))) { const x = readLive(e); if (x) live.set(String(e.id), x); }
    liveError = false;
    liveAt = Date.now();
  } catch { liveError = true; }
  data.matches.forEach(withLive);
  render();
}

function liveRow(m) {
  const x = live.get(m.id);
  const on = m.state === 'in' && !m.off;
  const shown = m.state !== 'pre' && m.home.score !== null;
  const p = localStorage.getItem('livePercent') === '1' ? m.prediction : null;
  const events = (home) => (x?.events ?? []).filter((e) => e.home === home).map((e) => el('div', {}, el('span', { class: e.red ? 'redcard' : 'goal', role: 'img', 'aria-label': e.red ? 'Red card' : 'Goal' }), `${e.name} ${e.minute}`));
  return el('button', { class: `liverow ${on ? 'on' : ''}`, type: 'button', onclick: () => open(m.slug, m.id) },
    el('div', { class: 'top' }, el('span', {}, m.competition), el('b', { class: on ? 'clock' : '' }, m.off ? 'Postponed' : on ? m.status : m.state === 'post' ? 'Final' : time(m))),
    el('div', { class: 'board' }, el('div', { class: 'team' }, logo(m.home), el('span', {}, m.home.name)),
      el('div', { class: 'result' }, shown ? `${m.home.score} - ${m.away.score}` : '–'), el('div', { class: 'team right' }, el('span', {}, m.away.name), logo(m.away))),
    x?.events.length > 0 && el('div', { class: 'events' }, el('div', {}, events(true)), el('div', {}, events(false))),
    p && el('div', { class: 'before' }, bar(m), el('div', { class: 'nums' }, whole(p).map((n, i) => el('span', {}, `${['Home', 'Draw', 'Away'][i]} ${n}%`)))));
}

function liveView() {
  const now = Date.now();
  const today = data.matches.filter((m) => m.state === 'in' || dayKey(m.date) === dayKey(now) || (m.date < now && m.date > now - 6 * 36e5));
  const group = (title, list) => list.length > 0 && el('section', {}, el('h2', { class: 'title second' }, title), el('div', { class: 'livegrid' }, list.map(liveRow)));
  const next = data.matches.find((m) => m.date > now && !today.includes(m));
  const percent = localStorage.getItem('livePercent') === '1';
  return el('div', { class: 'inner page' },
    el('div', { class: 'livehead' }, el('h2', { class: 'title' }, 'Live scores'),
      el('label', { class: 'switch' }, el('input', { type: 'checkbox', checked: percent, onchange: (e) => { localStorage.setItem('livePercent', e.target.checked ? '1' : '0'); render(); } }), 'Show percentages')),
    group('Playing now', today.filter((m) => m.state === 'in' && !m.off)),
    group('Later today', today.filter((m) => m.state === 'pre' && !m.off)),
    group('Finished', today.filter((m) => m.state === 'post' || m.off)),
    !today.length && el('p', { class: 'muted' }, `No matches today.${next ? ` The next one is ${next.home.name} – ${next.away.name}, ${dayName(next.date)} at ${time(next)}.` : ''}`),
    el('p', { class: 'source' }, liveError ? 'The live scores cannot be reached right now. Trying again in half a minute.' : `Scores refresh every 30 seconds while this page is open.${liveAt ? ` Last update ${new Date(liveAt).toLocaleTimeString('en-GB')}.` : ''}${percent ? ' Percentages are the prediction from before kick-off.' : ''}`));
}

/* ---------- pages ---------- */

const pageView = () => (view === 'live' ? liveView() : betsView(view === 'risky' ? 'risky' : 'picks'));

/** Replaces a scrolling box's content without losing the reader's place or the focused control. */
function refill(box, ...content) {
  const top = box.scrollTop;
  const at = box.contains(document.activeElement) ? [...box.querySelectorAll('button, input, a')].indexOf(document.activeElement) : -1;
  box.replaceChildren(...content);
  box.scrollTop = top;
  if (at >= 0) box.querySelectorAll('button, input, a')[at]?.focus({ preventScroll: true });
}

/** Wide screens: matches on the left, the chosen page or match on the right. Phones: one at a time. */
function render() {
  if (!data) return;
  renderList();
  if (!current && !narrow.matches) refill($('detail'), pageView());
}

function closeMatch() {
  current = null;
  draft = false;
  request++; // an analysis still loading must not reappear
  document.body.classList.remove('open');
  $('detail').dataset.id = '';
  $('detail').replaceChildren();
  history.replaceState(null, '', view === 'matches' ? '#' : `#${view}`);
}

function show(v) {
  view = v;
  for (const t of VIEWS) $(`tab-${t}`).setAttribute('aria-pressed', String(v === t));
  document.body.classList.toggle('on-page', v !== 'matches');
  closeMatch();
  render();
  $('list').scrollTop = 0;
  $('detail').scrollTop = 0;
  if (v === 'live') loadLive();
}

/* ---------- list ---------- */

let day0 = ''; // the day chosen in the strip above the list
function renderDays() {
  const comp = $('competition').value;
  const days = [...new Set(data.matches.filter((m) => !comp || m.slug === comp).map((m) => dayKey(m.date)))];
  if (day0 && !days.includes(day0)) day0 = '';
  const name = (k) => { const s = dayName(new Date(k).getTime()).split(','); return s.length > 1 ? s[0] : new Date(k).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
  const left = $('days').scrollLeft;
  $('days').replaceChildren(...['', ...days].map((k) => el('button', { type: 'button', 'aria-pressed': String(k === day0), onclick: () => { day0 = k; renderList(); $('list').scrollTop = 0; } }, k ? name(k) : 'All')));
  $('days').scrollLeft = left;
}

function renderList() {
  if (view !== 'matches' && narrow.matches) { refill($('list'), pageView()); return; }
  renderDays();
  const comp = $('competition').value;
  const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = plain($('search').value.trim());
  const rows = data.matches.filter((m) => (!comp || m.slug === comp) && (!day0 || dayKey(m.date) === day0)
    && (!q || [m.home.name, m.home.fullName, m.away.name, m.away.fullName].some((n) => plain(n).includes(q))));
  const box = $('list');
  const top = box.scrollTop;
  const focused = document.activeElement?.dataset?.id;
  const out = [];
  let day = null;
  for (const m of rows) {
    if (dayKey(m.date) !== day) { day = dayKey(m.date); out.push(el('div', { class: 'day' }, dayName(m.date))); }
    const p = m.prediction;
    const pick = p && pickOf(m);
    const begun = m.state !== 'pre' && m.home.score !== null && !m.off;
    const live = m.off ? 'Postponed' : m.state === 'in' ? m.status : m.state === 'post' ? 'Final' : null;
    const b = el('button', { class: 'match', 'aria-current': String(current?.id === m.id), onclick: () => open(m.slug, m.id) },
      el('div', { class: 'top' }, el('span', {}, `${time(m)} · ${m.competition}`), live && el('b', {}, live)),
      el('div', { class: 'teams' },
        el('div', { class: 'names' }, [m.home, m.away].map((t) => el('div', {}, logo(t), el('span', {}, t.name), begun && el('b', {}, t.score)))),
        !begun && (p ? el('div', { class: `tip ${pick.best >= 0.5 ? 'sure' : ''}` }, el('b', {}, `${pick.shown}%`), el('small', {}, pick.text === 'Draw' ? 'Draw' : pick.best === p.pHome ? m.home.name : m.away.name)) : el('small', { class: 'muted' }, 'No odds yet'))),
      begun && p && el('div', { class: 'small muted' }, `We said: ${pick.text}, ${pick.shown}%`),
      m.single && !m.off && el('div', { class: 'rowpick' }, el('span', {}, el('span', { class: 'muted' }, 'Best bet '), m.single.won === true ? '✓ ' : m.single.won === false ? '✗ ' : '', m.single.text), el('b', {}, dec(m.single.price, 2))));
    b.dataset.id = m.id;
    out.push(b);
  }
  if (!rows.length) out.push(el('p', { class: 'muted pad' }, data.matches.length ? 'No matches fit this filter.' : 'No matches coming up.'));
  box.replaceChildren(...out);
  box.scrollTop = top;
  if (focused) box.querySelector(`[data-id="${focused}"]`)?.focus({ preventScroll: true });
}

function renderHeader() {
  const s = $('bookmaker');
  if (document.activeElement !== s) {
    s.replaceChildren(
      el('option', { value: 'auto' }, 'Both sites'),
      ...data.settings.bookmakers.map((b) => el('option', { value: b }, b)));
    s.value = data.settings.bookmaker;
  }
  const c = $('competition');
  if (document.activeElement !== c) {
    const old = c.value;
    const comps = [...new Map(data.matches.map((m) => [m.slug, m.competition]))];
    c.replaceChildren(el('option', { value: '' }, 'All competitions'), ...comps.map(([v, n]) => el('option', { value: v }, n)));
    c.value = comps.some(([v]) => v === old) ? old : '';
  }
  const a = data.accuracy;
  $('record').textContent = a.n
    ? `${a.hits} of ${a.n} results right so far` : '';
  notice(data.problems.length ? `Some competitions could not be updated: ${data.problems.join('; ')}` : '');
}

function notice(text) { $('notice').textContent = text; $('notice').hidden = !text; }

/* ---------- match ---------- */

const card = (title, ...body) => el('section', { class: 'card' }, title && el('h2', {}, title), ...body);
const more = (title, ...body) => el('details', {}, el('summary', {}, title), ...body);
const two = (d, render) => el('div', { class: 'two' },
  [[d.home, d.homeTeam], [d.away, d.awayTeam]].map(([t, x]) => el('div', {}, el('h3', { class: 'club' }, logo(t), t.name), render(x, t))));
const KEYS = ['pHome', 'pDraw', 'pAway'];

function hero(d) {
  const team = (t) => el('div', {}, t.logo && el('img', { src: t.logo, alt: '', onerror: (e) => e.target.remove() }), el('div', { class: 'name' }, t.name));
  const p = d.prediction;
  const mid = d.off ? 'Postponed' : d.state === 'pre' ? time(d) : result(d);
  const pick = p && pickOf(d);
  const n = p && whole(p);
  return el('section', { class: 'card hero' },
    el('div', { class: 'when' }, `${d.competition} · ${dayName(d.date)}`),
    el('div', { class: 'versus' }, team(d.home), el('div', { class: 'mid' }, el('b', {}, mid), d.state !== 'pre' && d.status), team(d.away)),
    p ? el('div', { class: 'big' },
      el('div', { class: 'pick' }, pick.text, el('span', {}, d.started ? 'our prediction before kick-off' : strength(pick.best))),
      bar(d),
      el('div', { class: 'legend' }, ['home', 'draw', 'away'].map((c, i) => el('div', { class: c }, el('b', {}, `${n[i]}%`), [d.home.name, 'Draw', d.away.name][i]))))
      : el('p', { class: 'nothing' }, d.started ? 'No prediction was saved before this match started.' : 'No prediction yet: it appears once there are odds or league data.'));
}

/* ----- summary ----- */

function tilesOf(p) {
  const tile = (label, value, note) => el('div', {}, label, el('b', {}, value), note);
  // Close to even, a plain yes or no would say more than we know.
  const side = (chance, yes, no) => (Math.abs(chance - 0.5) < 0.05 ? ['50 – 50', `${pct(chance)} ${yes.toLowerCase()}`] : chance >= 0.5 ? [yes, `${pct(chance)} likely`] : [no, `${pct(1 - chance)} likely`]);
  return el('div', { class: 'tiles' }, tile('Likeliest score', p.score.replace('-', ' – ')),
    tile('Goals', ...side(p.over25, 'Over 2.5', 'Under 2.5')), tile('Both score', ...side(p.btts, 'Yes', 'No')));
}

/** The few things worth knowing, one short line each. */
function briefly(d) {
  const lines = [...(Array.isArray(d.verdict) ? d.verdict : [])];
  for (const [t, x] of [[d.home, d.homeTeam], [d.away, d.awayTeam]]) {
    const out = x.absences.filter((a) => a.regular && ['out', 'doubt'].includes(a.certainty)).map((a) => a.name);
    if (out.length) lines.push(`${t.name} may be without ${out.slice(0, 3).join(', ')}${out.length > 3 ? ` and ${out.length - 3} more` : ''}.`);
  }
  lines.push(...d.reasons);
  return lines.length > 0 && card('In short', el('ul', { class: 'points' }, lines.map((x) => el('li', {}, x))));
}

/** The one bet with the best value in this match. Best picks compares these across all matches. */
function singleCard(d) {
  const x = data?.matches.find((m) => m.id === d.id)?.single;
  if (d.off || (!x && d.started)) return null;
  if (!x) return card('Best bet', el('p', { class: 'muted' }, 'It appears once bookmakers publish their odds.'));
  const why = [...(x.background ?? []), x.others?.length > 0 && `Also ${x.others.map((o) => `${dec(o.price, 2)} at ${o.book}`).join(', ')}`,
    x.fair && `Worth playing at ${dec(x.fair, 2)} or more`, x.own != null && `Our team analysis gives it ${pct(x.own)}`].filter(Boolean);
  return card('Best bet', el('div', { class: 'single' }, betBody(x)), why.length > 0 && more('Why this bet', el('ul', { class: 'points small' }, why.map((s) => el('li', {}, s)))));
}

function scoresCard(p) {
  if (!p?.topScores) return null;
  const line = (label, chance) => el('div', { class: 'chance' }, el('span', {}, label), el('div', { class: 'meter', 'aria-hidden': 'true' }, el('span', { style: `width:${Math.round(chance * 100)}%` })), el('b', {}, pct(chance)));
  const g = p.group;
  const names = g?.scores.map((s) => (s === 'X' ? 'Any draw' : s.replace('-', '–')));
  return el('section', { class: 'card' }, more('All goals and scores',
    g && el('div', { class: 'scoregroup' }, el('h3', {}, 'Best group of scores'),
      el('div', { class: 'call' }, el('b', {}, names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0]), el('div', { class: 'odds' }, el('strong', {}, pct(g.p)), el('small', {}, 'likely'))),
      el('p', { class: 'small muted' }, `Worth playing at ${dec(g.fair, 2)} or more. Listed under ${g.lists.join(' and ')}.`)),
    el('div', { class: 'two' }, el('div', {}, el('h3', {}, 'Goals'), line('Over 1.5', p.over15), line('Over 2.5', p.over25), line('Over 3.5', p.over35), line('Both score', p.btts)),
      el('div', {}, el('h3', {}, 'Likeliest scores'), p.topScores.slice(0, 4).map((s) => line(`${s.h} – ${s.a}`, s.p))))));
}

function basis(d) {
  const p = d.prediction;
  if (!p || d.started) return null;
  const from = p.source === 'model' ? 'No odds yet, so this comes from our team analysis alone.' : p.kind === 'manual' ? `Based on the odds you typed in (${p.label}).` : `Based on ${p.label} odds.`;
  return el('p', { class: 'small muted' }, p.missing && `${p.missing} has no odds for this match. `, `${from} For 90 minutes, without extra time.`);
}

/* ----- analysis ----- */

const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const squares = (t) => el('span', { class: 'form', role: 'img', 'aria-label': `Last results, newest first: ${[...t.recent].reverse().map((r) => r.result).join(' ')}` }, [...t.recent].reverse().map((r) => el('span', { class: r.result }, r.result)));

/** Both teams side by side, one line per aspect. No odds are used here. */
function compareCard(d) {
  const list = (d.aspects ?? []).filter((x) => x.home && x.away);
  if (!list.length) return card('Team against team', el('p', { class: 'muted' }, 'There are not enough recent matches of these teams to compare them.'));
  const long = (x) => (x.rank ? Math.round(((x.of - x.rank + 1) / x.of) * 100) : 0);
  const row = (x) => el('div', { class: 'aspect' },
    ['home', 'away'].map((side) => el('b', { class: `${side} ${x.better === side ? 'better' : ''}`, title: x[side].rank && `${ordinal(x[side].rank)} of ${x[side].of} in the league` },
      x.key === 'form' ? squares(d[`${side}Team`]) : x[side].value)),
    el('span', { class: 'what' }, x.title),
    x.home.rank && el('div', { class: 'duel', 'aria-hidden': 'true' }, ['home', 'away'].map((side) => el('div', { class: `${side} ${x.better === side ? 'better' : ''}` }, el('span', { style: `width:${long(x[side])}%` })))));
  const [h, a] = [d.homeTeam.league, d.awayTeam.league];
  return card('Team against team',
    el('div', { class: 'sides' }, el('span', {}, logo(d.home), d.home.name), el('span', {}, d.away.name, logo(d.away))),
    list.filter((x) => x.counts).map(row),
    list.some((x) => !x.counts) && [list.some((x) => x.counts) && el('h3', { class: 'group' }, 'Also worth knowing'), list.filter((x) => !x.counts).map(row)],
    el('p', { class: 'source' }, list.some((x) => x.home.rank) ? `A longer bar means better than the rest of the league${h !== a ? ` (${h} and ${a}, so the two bars cannot be compared)` : ''}. ` : '', 'Green marks the better team.'));
}

function ownCard(d) {
  const m = d.model;
  if (!m) return null;
  const n = whole(m);
  const odds = d.prediction?.source === 'odds' ? d.prediction : null;
  const gap = odds && KEYS.map((k) => m[k] - odds[k]);
  const most = gap ? gap.reduce((x, y, i) => (Math.abs(y) > Math.abs(gap[x]) ? i : x), 0) : 0;
  const names = [d.home.name, 'Draw', d.away.name];
  const line = (label, p) => { const q = whole(p); return el('div', { class: 'opinion' }, el('span', {}, label), bar({ ...d, prediction: p }), el('div', { class: 'nums' }, q.map((x, i) => el('span', {}, `${names[i]} ${x}%`)))); };
  if (!odds) return card('What the analysis says', line('Teams only, no odds', m));
  return card('Do the bookmakers agree?', line('Our team analysis', m), line('Bookmakers', odds),
    el('p', {}, Math.abs(gap[most]) < 0.07 ? 'Yes, more or less.' : `Not quite. They give ${most === 1 ? 'the draw' : names[most]} ${gap[most] > 0 ? 'less' : 'more'} chance (${pct(odds[KEYS[most]])} instead of ${n[most]}%), often because of injuries or other news.`),
    more('How this works', el('p', { class: 'small muted' }, 'Our analysis looks only at points, goals and shots; everything else on this page is there to complete the picture. The bookmakers also know the latest news. In tests they were more accurate, so the final prediction follows them.')));
}

/** Expected shots and corners, for each team and together. */
function countsCard(d) {
  if (!d.counts) return null;
  const cell = (x, shown = Math.round(x.mean)) => el('td', {}, el('b', {}, shown), el('div', { class: 'small muted' }, `${x.low}–${x.high}`));
  const row = (k, label) => { const c = d.counts[k]; return c && el('tr', {}, el('td', {}, label), cell(c.home), cell(c.away), cell(c.total, Math.round(c.home.mean) + Math.round(c.away.mean))); };
  return card('Expected shots and corners',
    el('div', { class: 'scroll' }, el('table', { class: 'counts' }, el('thead', {}, el('tr', {}, ['', d.home.name, d.away.name, 'Total'].map((t) => el('th', { scope: 'col' }, t)))),
      el('tbody', {}, row('shots', 'Shots'), row('onTarget', 'On target'), row('corners', 'Corners')))),
    more('How reliable is this?', el('p', { class: 'small muted' }, 'The small numbers are the usual range: about three matches in four end inside it. On 10,309 past matches we named the team with more shots 70% of the time, and the one with more corners 65%. Totals are much harder: these were barely better than the league average.')));
}

/* ----- team news ----- */

const link = (href, text) => el('a', { href: /^https?:\/\//.test(href) ? href : null, target: '_blank', rel: 'noopener noreferrer' }, text);
const LEVEL = { out: 'Out', doubt: 'Doubtful', check: 'To check', bench: 'Bench' };
function absenceCard(d) {
  const known = d.homeTeam.lineup && d.awayTeam.lineup;
  const items = (list) => el('ul', { class: 'plain people' }, list.map((a) => el('li', {},
    el('div', {}, el('b', {}, a.name), el('span', { class: `tag ${a.certainty}` }, LEVEL[a.certainty])),
    el('div', { class: 'small muted' }, a.reasons.slice(0, 1).map((r) => (r.link ? link(r.link, r.title) : r.text))))));
  return card(known ? 'Regulars not starting' : 'Who might be missing', two(d, (t) => {
    const sure = t.absences.filter((a) => a.certainty !== 'check');
    const maybe = t.absences.filter((a) => a.certainty === 'check').slice(0, 10);
    return [sure.length ? items(sure) : el('p', { class: 'muted' }, 'Nobody confirmed.'), maybe.length > 0 && more(`${maybe.length} to check`, items(maybe))];
  }), !known && el('p', { class: 'source' }, 'Official line-ups appear here about an hour before kick-off.'));
}

const ago = (t) => { const h = (Date.now() - t) / 36e5; return h < 1 ? 'just now' : h < 24 ? `${Math.floor(h)} h ago` : `${Math.floor(h / 24)} d ago`; };
const TOPIC = { injury: 'Injury', suspension: 'Suspension', return: 'Return', lineup: 'Line-up', coach: 'Coach' };
const NEWS_SHOWN = 3;
const newsItem = (n) => el('li', {}, el('a', { class: 'newsitem', href: /^https?:\/\//.test(n.link) ? n.link : null, target: '_blank', rel: 'noopener noreferrer' },
  el('span', { class: 'newsmeta' }, n.topics.slice(0, 1).map((t) => el('span', { class: `chip ${t}` }, TOPIC[t])), [n.source, ago(n.date)].filter(Boolean).join(' · ')),
  el('span', { class: 'headline' }, n.title)));
const newsList = (list) => (list.length ? [el('ul', { class: 'news' }, list.slice(0, NEWS_SHOWN).map(newsItem)),
  list.length > NEWS_SHOWN && more(`${list.length - NEWS_SHOWN} more`, el('ul', { class: 'news' }, list.slice(NEWS_SHOWN).map(newsItem)))]
  : el('p', { class: 'muted' }, 'No recent headlines.'));
const newsCard = (d) => [d.matchNews.length > 0 && card('About this match', newsList(d.matchNews)), card('Latest news', two(d, (t) => newsList(t.news)))];

function lineupCard(d) {
  if (!d.homeTeam.lineup && !d.awayTeam.lineup) return null;
  return card('Official line-ups', two(d, (t) => (t.lineup ? [t.lineup.formation && el('p', { class: 'muted small' }, t.lineup.formation), el('ol', { class: 'eleven' }, t.lineup.xi.map((p) => el('li', {}, p.name)))] : el('p', { class: 'muted' }, 'Not announced yet.'))));
}

/* ----- stats ----- */

function statsCard(d) {
  const { homeTeam: h, awayTeam: a } = d;
  const row = (label, get, fmt = dec) => {
    const [x, y] = [get(h) ?? null, get(a) ?? null];
    return x === null && y === null ? null : el('tr', {}, el('td', {}, label), el('td', {}, x === null ? '–' : fmt(x)), el('td', {}, y === null ? '–' : fmt(y)));
  };
  const table = (rows) => el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['', d.home.name, d.away.name].map((t) => el('th', { scope: 'col' }, t)))), el('tbody', {}, rows)));
  const s = (k) => (t) => t.season?.[k];
  const v = (k) => (t) => t.venue?.[k];
  const l = (k) => (t) => t.last?.[k];
  const n0 = (x) => `${x}`;
  const main = [
    row('League position', (t) => t.table?.rank, ordinal), row('Points', (t) => t.table?.points, n0),
    row('Goals scored', s('scored')), row('Goals conceded', s('conceded')), row('Shots', s('shots')), row('Shots on target', s('onTarget')), row('Corners', s('corners')), row('Yellow cards', s('yellow')),
    row('Over 2.5 goals', s('over25'), pct), row('Both teams scored', s('btts'), pct),
  ].filter(Boolean);
  const rest = [
    row('Points per match', s('points'), (x) => dec(x, 2)), row('Expected goals', s('xg')), row('Expected goals allowed', s('xgAgainst')), row('Shots on target allowed', s('onTargetAgainst')),
    row('Matches without conceding', s('cleanSheets'), pct), row('Matches without scoring', s('failedToScore'), pct),
    row('Wins (home team at home, away team away)', v('wins'), pct), row('Goals scored there', v('scored')), row('Goals conceded there', v('conceded')), row('Days since last match', (t) => t.rest, n0),
  ].filter(Boolean);
  const recent = [row('Possession', l('possession'), (x) => `${Math.round(x)}%`), row('Shots', l('shots')), row('Shots on target', l('onTarget')), row('Corners', l('corners')), row('Fouls', l('fouls')), row('Yellow cards', l('yellow'))].filter(Boolean);
  const leagues = [...new Set([h.league, a.league].filter(Boolean))];
  if (!main.length && !rest.length && !recent.length) return card('Statistics', el('p', { class: 'muted' }, 'No statistics are available for these teams.'));
  return card(`This season${leagues.length ? ` in ${leagues.join(' and ')}` : ''}`, main.length > 0 && [el('p', { class: 'small muted' }, 'Average per match'), table(main)],
    rest.length > 0 && more('More figures', table(rest)), recent.length > 0 && more('Last five matches, all competitions', table(recent)));
}

function formCard(d) {
  const score = (g) => `${g.homeScore ?? '–'}–${g.awayScore ?? '–'}`;
  const date = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return [card('Last matches', two(d, (t) => [
    t.recent.length ? el('ul', { class: 'plain games' }, [...t.recent].reverse().map((r) => el('li', { title: r.competition }, el('span', { class: 'form' }, el('span', { class: r.result }, r.result)),
      el('span', {}, `${r.opponent} `, el('span', { class: 'muted small' }, r.home ? 'home' : 'away')), el('b', {}, r.home ? score(r) : score({ homeScore: r.awayScore, awayScore: r.homeScore })), el('span', { class: 'muted small' }, date(r.date)))))
      : el('p', { class: 'muted' }, 'No recent matches found.'),
    t.scorers.length > 0 && el('p', { class: 'small muted', style: 'margin-top:8px' }, `Scorers: ${t.scorers.map((s) => `${s.name} ${s.goals}`).join(', ')}`)])),
  d.h2h.length > 0 && card('Past meetings', el('ul', { class: 'plain games meet' }, d.h2h.map((g) => el('li', {}, el('span', {}, g.home), el('b', {}, score(g)), el('span', {}, g.away), el('span', { class: 'muted small' }, new Date(g.date).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }))))))];
}

/* ----- odds ----- */

function oddsCard(d) {
  if (d.started || d.off) return card('Odds', el('p', { class: 'muted' }, 'Odds are shown only before kick-off.'));
  const used = d.prediction?.label ?? '';
  const rows = d.books.map((b) => el('tr', { class: used.split(' + ').includes(b.name) ? 'used' : null },
    el('td', {}, b.name, !b.live && el('div', { class: 'muted small' }, 'not live')), el('td', {}, dec(b.odds.home, 2)), el('td', {}, dec(b.odds.draw, 2)), el('td', {}, dec(b.odds.away, 2))));
  const totals = d.books.filter((b) => b.total).map((b) => el('tr', {}, el('td', {}, b.name), el('td', {}, `${b.total.line}`), el('td', {}, dec(b.total.over, 2)), el('td', {}, dec(b.total.under, 2))));
  const table = (head, body) => el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, head.map((t) => el('th', { scope: 'col' }, t)))), el('tbody', {}, body)));
  const m = d.manual;
  const error = el('span', { class: 'error', role: 'alert' });
  const input = (name, label, value) => el('label', {}, label, el('input', { name, value: value ?? '', inputmode: name === 'name' ? 'text' : 'decimal', autocomplete: 'off', placeholder: name === 'name' ? 'e.g. Sisal' : name === 'over' || name === 'under' ? 'optional' : '' }));
  const save = async (odds, button) => {
    error.textContent = '';
    button.disabled = true;
    try {
      await api('/api/manual', { id: d.id, odds });
      if (odds?.name) localStorage.setItem('bookName', odds.name);
      draft = false;
      await Promise.all([loadDetail(), loadList()]);
    } catch (e) { error.textContent = e.message; button.disabled = false; }
  };
  const form = el('form', { oninput: () => { draft = true; }, onsubmit: (e) => { e.preventDefault(); save(Object.fromEntries(new FormData(e.target)), e.submitter ?? e.target.querySelector('button')); } },
    input('name', 'Bookmaker', m?.name ?? localStorage.getItem('bookName')), input('home', '1 (home)', m?.odds.home), input('draw', 'X (draw)', m?.odds.draw), input('away', '2 (away)', m?.odds.away),
    input('over', 'Over 2.5', m?.total?.over), input('under', 'Under 2.5', m?.total?.under),
    el('div', { class: 'actions' }, el('button', { class: 'primary', type: 'submit' }, 'Use these odds'),
      m && el('button', { type: 'button', onclick: (e) => save(null, e.target) }, 'Remove my odds'), error));
  return [card('Who wins', rows.length ? table(['Bookmaker', '1', 'X', '2'], rows) : el('p', { class: 'muted' }, 'No bookmaker has odds for this match yet.')),
    totals.length > 0 && card('Goals', table(['Bookmaker', 'Line', 'Over', 'Under'], totals)),
    card('Use odds from another site', el('p', { class: 'small muted' }, 'Copy them from Snai, Sisal or any other bookmaker, and the prediction will use them.'), el('div', { class: 'manual' }, form))];
}

/* ----- the page ----- */

const PARTS = {
  summary: ['Summary', (d) => [d.prediction && tilesOf(d.prediction), singleCard(d), briefly(d), scoresCard(d.prediction), basis(d)]],
  analysis: ['Analysis', (d) => [compareCard(d), ownCard(d), countsCard(d)]],
  news: ['News', (d) => [lineupCard(d), absenceCard(d), newsCard(d)]],
  stats: ['Stats', (d) => [formCard(d), statsCard(d)]],
  odds: ['Odds', (d) => oddsCard(d)],
};
let part = 'summary';

function renderDetail(d, keepScroll) {
  const box = $('detail');
  const top = box.scrollTop;
  const choose = (k) => {
    part = k;
    draft = false;
    renderDetail(d, true);
    // A new section starts from its beginning, just under the buttons.
    const past = box.getBoundingClientRect().top - box.querySelector('.part').getBoundingClientRect().top + box.querySelector('.parts').offsetHeight + 12;
    if (past > 0) box.scrollTop -= past;
    box.querySelector(`[data-part="${k}"]`)?.focus({ preventScroll: true });
  };
  box.replaceChildren(el('div', { class: 'inner' },
    el('button', { class: 'back', onclick: () => { closeMatch(); render(); } }, `← ${{ matches: 'Back', picks: 'Best picks', risky: 'Risky bets', live: 'Live scores' }[view]}`),
    hero(d),
    el('div', { class: 'parts', role: 'group', 'aria-label': 'Sections' }, Object.entries(PARTS).map(([k, [name]]) => el('button', { type: 'button', 'data-part': k, 'aria-pressed': String(k === part), onclick: () => choose(k) }, name))),
    el('div', { class: 'part' }, PARTS[part][1](d)),
    d.problems.length > 0 && el('p', { class: 'small warn' }, `Missing right now: ${d.problems.join('; ')}.`),
    el('p', { class: 'small muted' }, `Updated at ${new Date(d.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}. A prediction is a probability, not a certainty.`)));
  box.scrollTop = keepScroll ? top : 0;
}

/* ---------- loading ---------- */

async function loadList() {
  try { data = await api('/api/matches'); data.matches.forEach(withLive); renderHeader(); render(); loadLive(); }
  catch (e) {
    notice(e.message);
    if (!data) $('list').replaceChildren(el('p', { class: 'muted pad' }, 'The matches could not be loaded. Trying again in a minute.'));
  }
}

async function loadDetail() {
  if (!current) return;
  const mine = ++request;
  const { slug, id } = current;
  try {
    const d = await api(`/api/match/${slug}/${id}`);
    if (mine !== request || current?.id !== id || draft) return; // the user has moved on
    withLive(d);
    if (d.state !== 'pre') d.started = true;
    const openNews = [...$('detail').querySelectorAll('details')].map((x) => x.open);
    renderDetail(d, $('detail').dataset.id === id);
    if ($('detail').dataset.id === id) $('detail').querySelectorAll('details').forEach((x, i) => { x.open = openNews[i] ?? false; });
    $('detail').dataset.id = id;
  } catch (e) {
    if (mine !== request) return;
    if ($('detail').dataset.id === id) notice(e.message);
    else $('detail').replaceChildren(el('div', { class: 'inner' }, el('p', { class: 'error' }, e.message), el('button', { style: 'justify-self:start', onclick: () => open(slug, id) }, 'Try again')));
  }
}

function open(slug, id) {
  current = { slug, id };
  part = 'summary';
  draft = false;
  document.body.classList.add('open');
  history.replaceState(null, '', `#${slug}/${id}`);
  $('detail').dataset.id = '';
  $('detail').scrollTop = 0;
  $('detail').replaceChildren(el('p', { class: 'muted pad' }, 'Loading…'));
  if (data) renderList();
  $('detail').focus({ preventScroll: true });
  loadDetail();
}

for (const v of VIEWS) $(`tab-${v}`).addEventListener('click', () => show(v));
narrow.addEventListener('change', render);
$('competition').addEventListener('change', renderList);
$('search').addEventListener('input', () => data && renderList());
$('bookmaker').addEventListener('change', async (e) => {
  const s = e.target;
  s.blur();
  try { await api('/api/bookmaker', { name: s.value }); } catch (x) { notice(x.message); }
  await Promise.all([loadList(), loadDetail()]);
});

loadList();
const hash = /^#([\w.]+)\/(\d+)$/.exec(location.hash);
if (hash) open(hash[1], hash[2]);
else if (VIEWS.includes(location.hash.slice(1))) show(location.hash.slice(1));
setInterval(() => { if (!document.hidden && view === 'live') loadLive(); }, 30_000);
setInterval(() => { if (!document.hidden) { loadList(); loadDetail(); } }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadList(); loadDetail(); } });
