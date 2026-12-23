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

function priceNote(x) {
  if (x.value >= 0) return ['good', `Good price: worth ${dec(x.fair, 2)}`];
  if (x.value > -0.05) return ['', `Close to its worth (${dec(x.fair, 2)})`];
  return ['low', `Pays less than its worth (${dec(x.fair, 2)})`];
}

function pickCard({ x, m }) {
  return el('button', { class: 'pickcard', type: 'button', onclick: () => open(x.slug, x.id) },
    el('div', { class: 'top' }, el('span', {}, `${m.competition} · ${new Date(m.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(m)}`)),
    el('div', { class: 'pair' }, logo(m.home), el('span', {}, `${m.home.name} – ${m.away.name}`), logo(m.away)),
    betBody(x));
}

function betBody(x) {
  const [tone, note] = x.won === true ? ['good', 'Came in'] : x.won === false ? ['low', 'Did not come in'] : x.won === null ? ['', 'Did not play: stake returned'] : x.value === undefined ? ['', 'Chosen before kick-off'] : priceNote(x);
  return [
    el('div', { class: 'call' }, el('b', {}, x.text), el('span', { class: 'odds' }, el('strong', {}, dec(x.price, 2)), el('small', {}, x.book))),
    el('div', { class: 'meter', 'aria-hidden': 'true' }, el('span', { style: `width:${Math.round(x.p * 100)}%` })),
    el('div', { class: 'facts' }, el('span', {}, el('b', {}, pct(x.p)), ' chance'), el('span', { class: tone }, note)),
    x.own != null && x.won === undefined && el('div', { class: 'small' }, `Team analysis on its own: ${pct(x.own)}${x.own < x.p - 0.07 ? ', less convinced' : x.own > x.p + 0.07 ? ', more convinced' : ', agrees'}`),
    x.others?.length > 0 && el('div', { class: 'small muted' }, `Also ${x.others.map((o) => `${dec(o.price, 2)} at ${o.book}`).join(', ')}`),
    x.background?.length > 0 && el('ul', { class: 'plain small muted' }, x.background.map((s) => el('li', {}, s)))];
}

/** The one bet with the best value in this match. Best picks compares these across all matches. */
function singleCard(d) {
  const x = data?.matches.find((m) => m.id === d.id)?.single;
  if (d.off || (!x && d.started)) return null;
  if (!x) return card('Best bet of this match', el('p', { class: 'muted' }, 'It appears once bookmakers publish their odds.'));
  const r = data.accuracy.bets?.single;
  return card('Best bet of this match', el('div', { class: 'single' }, betBody(x)),
    el('p', { class: 'source' }, r?.n ? `Results so far, all matches: ${r.hits} of ${r.n} came in, ${r.profit >= 0 ? 'won' : 'lost'} ${dec(Math.abs(r.profit / r.n) * 100)}% of the money staked. ` : '',
      d.started ? '' : 'The best value among the bets on this match. The strongest of all matches are in Best picks.'));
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
    range: 'best', title: 'Best picks', text: 'Odds between 1.30 and 1.60. The bets with the best value, one per match, by date and time.', players: 'Player bets, 1.30 to 1.60',
    test: 'In a test on 735 past matches these match bets came in 69% of the time and roughly broke even. Player bets came in 64% of the time and lost about 8%.',
  },
  risky: {
    range: 'risky', title: 'Risky bets', text: 'Odds between 2.00 and 3.50. Expect most of these to lose. By date and time.', players: 'Risky player bets',
    test: 'In a test on 735 past matches about four in ten of these came in, and they lost about 5% overall. Above 3.50 the losses were much bigger, so those are left out.',
  },
};

function betsView(name) {
  const page = PAGES[name];
  const { top = [], players = [] } = data.picks?.[page.range] ?? {};
  const cards = (list, none) => { const days = betDays(list); return days.length ? days : el('p', { class: 'muted' }, none); };
  const r = data.accuracy.bets?.[page.range];
  return el('div', { class: 'inner page' },
    el('div', {}, el('h2', { class: 'title' }, page.title), el('p', { class: 'muted' }, page.text, data.picks?.compared ? ` ${data.picks.compared.toLocaleString('en-GB')} prices from Bet365 and DraftKings compared.` : '')),
    cards(top, 'Nothing in this range right now. Bets appear once bookmakers publish their odds.'),
    el('div', {}, el('h2', { class: 'title second' }, page.players), el('p', { class: 'muted' }, 'Only regular starters. Check the line-up before playing.')),
    cards(players, 'No player bets right now. Bookmakers publish them a few days before the match.'),
    el('p', { class: 'source' }, r?.n ? `Results so far: ${r.hits} of ${r.n} came in (${pct(r.hits / r.n)}, ${pct(r.expected / r.n)} expected), ${r.profit >= 0 ? 'won' : 'lost'} ${dec(Math.abs(r.profit / r.n) * 100)}% of the money staked. ` : '',
      page.test, ' Odds change, so check them at the bookmaker. 18+, only stake what you can afford to lose.'));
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

function renderList() {
  if (view !== 'matches' && narrow.matches) { refill($('list'), pageView()); return; }
  const comp = $('competition').value;
  const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const q = plain($('search').value.trim());
  const rows = data.matches.filter((m) => (!comp || m.slug === comp)
    && (!q || [m.home.name, m.home.fullName, m.away.name, m.away.fullName].some((n) => plain(n).includes(q))));
  const box = $('list');
  const top = box.scrollTop;
  const focused = document.activeElement?.dataset?.id;
  const out = [];
  let day = null;
  for (const m of rows) {
    if (dayKey(m.date) !== day) { day = dayKey(m.date); out.push(el('div', { class: 'day' }, dayName(m.date))); }
    const p = m.prediction;
    const n = p && whole(p);
    const live = m.off ? 'Postponed' : m.state === 'in' ? `${m.status} · ${result(m)}` : m.state === 'post' ? `Final ${result(m)}` : null;
    const b = el('button', { class: 'match', 'aria-current': String(current?.id === m.id), onclick: () => open(m.slug, m.id) },
      el('div', { class: 'top' }, el('span', {}, `${time(m)} · ${m.competition}`), live && el('b', {}, live)),
      el('div', { class: 'teams' },
        el('div', { class: 'names' }, [m.home, m.away].map((t) => el('div', {}, logo(t), el('span', {}, t.name)))),
        p && el('div', { class: 'score', title: 'Predicted score' }, p.score.split('-').map((g) => el('span', {}, g)))),
      p ? [bar(m), el('div', { class: 'nums' }, n.map((x) => el('span', {}, `${x}%`)))]
        : el('div', { class: 'small muted' }, m.state === 'pre' && !m.off ? 'No odds published yet' : 'No prediction was saved before kick-off'),
      m.single && !m.off && el('div', { class: 'rowpick' }, el('span', {}, el('span', { class: 'muted' }, 'Best bet: '), m.single.won === true ? '✓ ' : m.single.won === false ? '✗ ' : '', m.single.text), el('b', {}, dec(m.single.price, 2))));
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
      el('option', { value: 'auto' }, 'Both (recommended)'),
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
    ? `Track record: ${a.hits} of ${a.n} results right (${pct(a.hits / a.n)}, ${pct(a.expected / a.n)} expected)`
    : 'Track record: starts once predicted matches finish';
  notice(data.problems.length ? `Some competitions could not be updated: ${data.problems.join('; ')}` : '');
}

function notice(text) { $('notice').textContent = text; $('notice').hidden = !text; }

/* ---------- match ---------- */

const card = (title, ...body) => el('section', { class: 'card' }, title && el('h2', {}, title), ...body);
const two = (d, render) => el('div', { class: 'two' },
  [[d.home, d.homeTeam], [d.away, d.awayTeam]].map(([t, x]) => el('div', {}, el('h3', {}, t.name), render(x, t))));

function headCard(d) {
  const team = (t) => el('div', {}, t.logo && el('img', { src: t.logo, alt: '', onerror: (e) => e.target.remove() }), el('div', { class: 'name' }, t.name));
  const mid = d.off ? 'Postponed' : d.state === 'pre' ? time(d) : result(d);
  return card(null, el('div', { class: 'versus' }, team(d.home),
    el('div', { class: 'mid' }, d.competition, el('b', {}, mid), d.state === 'pre' ? dayName(d.date) : d.status, d.venue && el('div', {}, d.venue)), team(d.away)));
}

function predictionCard(d) {
  const p = d.prediction;
  if (!p) return card('Prediction', el('p', { class: 'muted' }, d.started ? 'No prediction was saved before this match started.' : 'No odds or league data are available for this match yet. You can enter odds below.'));
  const pick = pickOf(d);
  const n = whole(p);
  const names = [d.home.name, 'Draw', d.away.name];
  const from = d.started ? 'This prediction was saved before kick-off and has not changed since.'
    : p.source === 'model' ? 'No bookmaker has odds for this match yet, so this uses the team analysis alone. It will get more accurate once odds appear.'
      : p.kind === 'manual' ? `Based on the odds you entered (${p.label}).` : `Based on ${p.label} odds.`;
  return card(d.started ? 'Prediction before kick-off' : 'Prediction',
    el('div', { class: 'pick' }, `${pick.text}, ${pick.shown}% `, el('span', { class: 'muted small' }, strength(pick.best))),
    el('div', { class: 'big' }, bar(d)),
    el('div', { class: 'legend' }, ['home', 'draw', 'away'].map((c, i) => el('div', {}, el('b', {}, `${n[i]}%`), el('i', { class: c }), names[i]))),
    el('div', { class: 'tiles' },
      el('div', {}, 'Predicted score', el('b', {}, p.score.replace('-', ' - '))),
      p.xgHome !== undefined && el('div', {}, 'Expected goals', el('b', {}, `${dec(p.xgHome)} - ${dec(p.xgAway)}`)),
      el('div', {}, 'Over 2.5 goals', el('b', {}, pct(p.over25))),
      el('div', {}, 'Both teams score', el('b', {}, pct(p.btts))),
      p.over15 !== undefined && el('div', {}, 'Over 1.5 / 3.5 goals', el('b', {}, `${pct(p.over15)} / ${pct(p.over35)}`))),
    p.topScores && el('p', { class: 'source' }, `Likeliest scores: ${p.topScores.map((s) => `${s.h}-${s.a} (${pct(s.p)})`).join(', ')}`),
    p.missing && el('p', { class: 'source warn' }, `${p.missing} has no odds for this match, so ${p.source === 'model' ? 'the team analysis is' : `${p.label} is`} used instead.`),
    d.reasons.length > 0 && el('ul', { class: 'moves' }, d.reasons.map((r) => el('li', {}, r))),
    el('p', { class: 'source' }, `${from} Result after 90 minutes, without extra time.`));
}

function oddsCard(d) {
  if (d.started || d.off) return null;
  const used = d.prediction?.label ?? '';
  const rows = d.books.map((b) => el('tr', { class: used.split(' + ').includes(b.name) ? 'used' : null },
    el('td', {}, b.name, !b.live && el('span', { class: 'muted small' }, ' (not live)')), el('td', {}, dec(b.odds.home, 2)), el('td', {}, dec(b.odds.draw, 2)), el('td', {}, dec(b.odds.away, 2)),
    el('td', {}, b.total ? `${dec(b.total.over, 2)} / ${dec(b.total.under, 2)} (${b.total.line} goals)` : '–'), el('td', {}, `${dec(b.margin)}%`)));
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
  return card('Bookmaker odds',
    rows.length ? el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Bookmaker', '1', 'X', '2', 'Over / under', 'Margin'].map((t) => el('th', { scope: 'col' }, t)))), el('tbody', {}, rows)))
      : el('p', { class: 'muted' }, 'No bookmaker odds are published for this match yet.'),
    el('div', { class: 'manual' }, el('h3', {}, 'Use odds from another site'), el('p', { class: 'small muted' }, 'Copy the odds from any bookmaker, such as Snai or Sisal, and the prediction will use them.'), form));
}

const LEVEL = { out: 'Out', doubt: 'Doubtful', check: 'To check', bench: 'Bench' };
function absenceCard(d) {
  const known = d.homeTeam.lineup && d.awayTeam.lineup;
  return card(known ? 'Official line-ups: regulars not starting' : 'Who might be missing',
    two(d, (t) => (t.absences.length ? el('ul', { class: 'plain' }, t.absences.slice(0, 12).map((a) => el('li', {},
      el('span', { class: `tag ${a.certainty}` }, LEVEL[a.certainty]), el('b', {}, a.name), a.regular && !known && el('span', { class: 'muted small' }, ' regular starter'),
      el('div', { class: 'small muted' }, a.reasons.map((r, i) => [i ? '; ' : '', r.link ? [`${r.text}: `, link(r.link, r.title)] : r.text])))))
      : el('p', { class: 'muted' }, 'Nobody found.'))),
    !known && el('p', { class: 'source' }, '"To check" comes from headlines or recent squads, so read the source before relying on it. Official line-ups appear here about an hour before kick-off.'));
}

const link = (href, text) => el('a', { href: /^https?:\/\//.test(href) ? href : null, target: '_blank', rel: 'noopener noreferrer' }, text);
const ago = (t) => { const h = (Date.now() - t) / 36e5; return h < 1 ? 'just now' : h < 24 ? `${Math.floor(h)} h ago` : `${Math.floor(h / 24)} d ago`; };
const TOPIC = { injury: 'Injury', suspension: 'Suspension', return: 'Return', lineup: 'Line-up', coach: 'Coach' };
const NEWS_SHOWN = 4;
const newsItem = (n) => el('li', {}, el('a', { class: 'newsitem', href: /^https?:\/\//.test(n.link) ? n.link : null, target: '_blank', rel: 'noopener noreferrer' },
  el('span', { class: 'newsmeta' }, n.topics.slice(0, 1).map((t) => el('span', { class: `chip ${t}` }, TOPIC[t])), [n.source, ago(n.date)].filter(Boolean).join(' · ')),
  el('span', { class: 'headline' }, n.title)));
const newsList = (list) => (list.length ? [el('ul', { class: 'news' }, list.slice(0, NEWS_SHOWN).map(newsItem)),
  list.length > NEWS_SHOWN && el('details', {}, el('summary', {}, `${list.length - NEWS_SHOWN} more`), el('ul', { class: 'news' }, list.slice(NEWS_SHOWN).map(newsItem)))]
  : el('p', { class: 'muted' }, 'No recent headlines.'));

function newsCard(d) {
  const section = (title, img, list) => el('div', { class: 'newsgroup' }, el('h3', {}, img, title), newsList(list));
  return card('Latest news', d.matchNews.length > 0 && section('About this match', null, d.matchNews),
    el('div', { class: 'two' }, section(d.home.name, logo(d.home), d.homeTeam.news), section(d.away.name, logo(d.away), d.awayTeam.news)));
}

function lineupCard(d) {
  if (!d.homeTeam.lineup && !d.awayTeam.lineup) return null;
  return card('Official line-ups', two(d, (t) => (t.lineup ? [t.lineup.formation && el('p', { class: 'muted small' }, t.lineup.formation), el('p', {}, t.lineup.xi.map((p) => p.name).join(', '))] : el('p', { class: 'muted' }, 'Not announced yet.'))));
}

function statsCard(d) {
  const { homeTeam: h, awayTeam: a } = d;
  const row = (label, get, fmt = dec) => {
    const x = get(h) ?? null;
    const y = get(a) ?? null;
    return x === null && y === null ? null : el('tr', {}, el('td', {}, label), el('td', {}, x === null ? '–' : fmt(x)), el('td', {}, y === null ? '–' : fmt(y)));
  };
  const table = (rows) => el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['', d.home.name, d.away.name].map((t) => el('th', { scope: 'col' }, t)))), el('tbody', {}, rows)));
  const s = (k) => (t) => t.season?.[k];
  const v = (k) => (t) => t.venue?.[k];
  const l = (k) => (t) => t.last?.[k];
  const season = [
    row('Position', (t) => t.table?.rank, (x) => `${x}`), row('Points', (t) => t.table?.points, (x) => `${x}`),
    row('Days since last match', (t) => t.rest, (x) => `${x}`),
    row('Points per match', s('points'), (x) => dec(x, 2)), row('Goals scored', s('scored')), row('Goals conceded', s('conceded')),
    row('Expected goals (chances created)', s('xg')), row('Expected goals allowed', s('xgAgainst')),
    row('Shots', s('shots')), row('Shots on target', s('onTarget')), row('Shots on target allowed', s('onTargetAgainst')),
    row('Corners', s('corners')), row('Yellow cards', s('yellow')), row('Matches without conceding', s('cleanSheets'), pct), row('Matches without scoring', s('failedToScore'), pct),
    row('Over 2.5 goals', s('over25'), pct), row('Both teams scored', s('btts'), pct),
    row('Wins (home team at home, away team away)', v('wins'), pct), row('Goals scored there', v('scored')), row('Goals conceded there', v('conceded')),
  ].filter(Boolean);
  const recent = [row('Possession', l('possession'), (x) => `${Math.round(x)}%`), row('Shots', l('shots')), row('Shots on target', l('onTarget')), row('Corners', l('corners')), row('Fouls', l('fouls')), row('Yellow cards', l('yellow'))].filter(Boolean);
  const leagues = [...new Set([h.league, a.league].filter(Boolean))];
  return card('Statistics',
    season.length > 1 && [el('h3', {}, `This season${leagues.length ? `, ${leagues.join(' and ')}` : ''} (per match)`), table(season)],
    recent.length > 0 && el('div', { style: 'margin-top:18px' }, el('h3', {}, 'Last five matches, all competitions (per match)'), table(recent)),
    season.length <= 1 && !recent.length && el('p', { class: 'muted' }, 'No statistics are available for these teams.'));
}

function formCard(d) {
  const score = (g) => `${g.homeScore ?? '–'}-${g.awayScore ?? '–'}`;
  const date = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
  return card('Form and past meetings', two(d, (t) => [
    t.recent.length ? [el('div', { class: 'form', role: 'img', 'aria-label': `Last results, newest first: ${[...t.recent].reverse().map((r) => r.result).join(' ')}` }, [...t.recent].reverse().map((r) => el('span', { class: r.result }, r.result))),
      el('ul', { class: 'plain small', style: 'margin-top:8px' }, [...t.recent].reverse().map((r) => el('li', {}, `${date(r.date)}: ${r.home ? 'home' : 'away'} vs ${r.opponent}, ${score(r)} `, el('span', { class: 'muted' }, r.competition))))]
      : el('p', { class: 'muted' }, 'No recent matches found.'),
    t.scorers.length > 0 && el('p', { class: 'small', style: 'margin-top:8px' }, `Recent goals: ${t.scorers.map((s) => `${s.name} ${s.goals}`).join(', ')}`)]),
  d.h2h.length > 0 && el('div', { style: 'margin-top:16px' }, el('h3', {}, 'Past meetings'), el('ul', { class: 'plain small' }, d.h2h.map((g) => el('li', {}, `${date(g.date)}: ${g.home} ${score(g)} ${g.away}`)))));
}

const ordinal = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** The two teams compared aspect by aspect. No odds are used here. */
function analysisCard(d) {
  const list = d.aspects ?? [];
  if (!list.length) return card('Team analysis', el('p', { class: 'muted' }, 'There are not enough recent matches of these teams to compare them.'));
  const cell = (x, side, better) => el('div', { class: `cell ${side} ${better === side ? 'better' : ''}` },
    x ? [el('div', {}, better === side && el('span', { class: 'ahead' }, 'Better'), x.rank && el('b', {}, `${ordinal(x.rank)} of ${x.of}`)), el('div', { class: x.rank ? 'small muted' : '' }, x.text)]
      : el('span', { class: 'muted' }, 'No data'));
  const rows = (some) => some.map((x) => el('div', { class: 'aspect', role: 'listitem' }, el('div', { class: 'what' }, x.title), cell(x.home, 'home', x.better), cell(x.away, 'away', x.better)));
  const group = (title, some) => some.length > 0 && el('div', { class: 'aspects' }, el('h3', {}, title), el('div', { role: 'list' }, rows(some)));
  const h = d.homeTeam.league;
  const a = d.awayTeam.league;
  const m = d.model;
  const n = m && whole(m);
  const odds = d.prediction?.source === 'odds' ? d.prediction : null;
  const keys = ['pHome', 'pDraw', 'pAway'];
  const gap = m && odds && keys.map((k) => m[k] - odds[k]);
  const most = gap ? gap.reduce((x, y, i) => (Math.abs(y) > Math.abs(gap[x]) ? i : x), 0) : 0;
  return card('Team analysis',
    d.verdict && el('p', { class: 'verdict' }, d.verdict),
    el('div', { class: 'aspecthead', 'aria-hidden': 'true' }, el('span', {}, logo(d.home), d.home.name), el('span', {}, d.away.name, logo(d.away))),
    group('What counts most', list.filter((x) => x.counts)), group('Also worth knowing', list.filter((x) => !x.counts)),
    h && a && h !== a && list.some((x) => x.counts) && el('p', { class: 'source' }, `Places are within each team's own league (${h} and ${a}), so they cannot be compared directly.`),
    m && el('div', { class: 'own' }, el('h3', {}, 'What this analysis says on its own'), bar({ ...d, prediction: m }),
      el('div', { class: 'nums' }, [d.home.name, 'Draw', d.away.name].map((t, i) => el('span', {}, `${t} ${n[i]}%`))),
      gap && el('p', {}, Math.abs(gap[most]) < 0.07 ? 'The bookmakers broadly agree with it.'
        : `The bookmakers give ${most === 1 ? 'the draw' : most ? d.away.name : d.home.name} ${gap[most] > 0 ? 'less' : 'more'} chance (${pct(odds[keys[most]])}). This is often because of injuries or other news that past matches cannot show.`)),
    m && el('p', { class: 'source' }, 'The first group decides the percentages of this analysis. In tests on past matches the second group added almost nothing, so it is there only to complete the picture.'));
}

/** Expected shots and corners, for each team and together. */
function countsCard(d) {
  if (!d.counts) return null;
  const cell = (x, shown = Math.round(x.mean)) => el('td', {}, el('b', {}, shown), el('div', { class: 'small muted' }, `${x.low}–${x.high}`));
  const row = (k, label) => d.counts[k] && el('tr', {}, el('td', {}, label), cell(d.counts[k].home), cell(d.counts[k].away), cell(d.counts[k].total, Math.round(d.counts[k].home.mean) + Math.round(d.counts[k].away.mean)));
  return card('Expected shots and corners',
    el('div', { class: 'scroll' }, el('table', { class: 'counts' }, el('thead', {}, el('tr', {}, ['', d.home.name, d.away.name, 'Match'].map((t) => el('th', { scope: 'col' }, t)))),
      el('tbody', {}, row('shots', 'Shots'), row('onTarget', 'Shots on target'), row('corners', 'Corners')))),
    el('p', { class: 'source' }, 'The small numbers are the usual range: about three matches in four end inside it. In a test on 10,309 past matches the team expected to have more shots did so 70% of the time, and the team expected to have more corners 65%. Match totals are much harder: these estimates were barely better than the league average.'));
}

function renderDetail(d, keepScroll) {
  const box = $('detail');
  const top = box.scrollTop;
  box.replaceChildren(el('div', { class: 'inner' },
    el('button', { class: 'back', onclick: () => { closeMatch(); render(); } }, `← ${{ matches: 'Back', picks: 'Back to best picks', risky: 'Back to risky bets', live: 'Back to live scores' }[view]}`),
    headCard(d), analysisCard(d), predictionCard(d), singleCard(d), countsCard(d),
    lineupCard(d), absenceCard(d), newsCard(d), oddsCard(d), statsCard(d), formCard(d),
    d.problems.length > 0 && el('p', { class: 'source warn' }, `Missing right now: ${d.problems.join('; ')}.`),
    el('p', { class: 'small muted' }, `Updated at ${new Date(d.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}. This page refreshes by itself. A prediction is a probability, not a certainty.`)));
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
  draft = false;
  document.body.classList.add('open');
  history.replaceState(null, '', `#${slug}/${id}`);
  $('detail').dataset.id = '';
  $('detail').scrollTop = 0;
  $('detail').replaceChildren(el('p', { class: 'muted pad' }, 'Reading the latest news, odds and statistics…'));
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
