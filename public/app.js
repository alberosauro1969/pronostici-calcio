'use strict';

const $ = (id) => document.getElementById(id);
let data = null;
let current = null; // { slug, id }
let draft = false; // true while the user is typing odds, so a refresh does not wipe them
let request = 0;
let view = 'matches'; // or 'picks'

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

function pickCard(x) {
  const m = data.matches.find((y) => y.id === x.id);
  if (!m || m.date <= Date.now()) return null;
  const good = x.snai && x.snai.value >= 0;
  return el('button', { class: 'pickcard', type: 'button', onclick: () => open(x.slug, x.id) },
    el('div', { class: 'top' }, el('span', {}, `${m.competition} · ${new Date(m.date).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${time(m)}`)),
    el('div', { class: 'pair' }, logo(m.home), el('span', {}, `${m.home.name} – ${m.away.name}`), logo(m.away)),
    el('div', { class: 'call' }, el('b', {}, x.text), el('span', { class: 'chance' }, pct(x.p))),
    el('div', { class: 'meter', 'aria-hidden': 'true' }, el('span', { style: `width:${Math.round(x.p * 100)}%` })),
    x.snai ? el('div', { class: `price ${good ? 'good' : ''}` }, `Snai pays ${dec(x.snai.price, 2)}: ${good ? 'a fair price or better' : 'less than it is worth'} (worth it from ${dec(x.minOdds, 2)})`)
      : el('div', { class: 'price' }, `Worth it only at odds of ${dec(x.minOdds, 2)} or more`),
    x.background.length > 0 && el('ul', { class: 'plain small muted' }, x.background.map((t) => el('li', {}, t))));
}

function picksView() {
  const { safe = [], bold = [] } = data.picks ?? {};
  const group = (title, text, list) => {
    const cards = list.map(pickCard).filter(Boolean);
    return el('section', { class: 'group' }, el('h2', {}, title), el('p', { class: 'small muted' }, text),
      cards.length ? el('div', { class: 'cards' }, cards) : el('p', { class: 'muted' }, 'None right now. They appear once bookmakers publish odds.'));
  };
  const r = data.accuracy.picks;
  return el('div', { class: 'inner picks' },
    group('Most likely to come in', 'One pick per match, the likeliest of 12 kinds of bet.', safe),
    group('Higher odds, riskier', 'Close to a coin toss: expect about four in ten to fail.', bold),
    el('p', { class: 'source' }, r?.n ? `Likeliest picks so far: ${r.hits} of ${r.n} came in (${pct(r.hits / r.n)}, ${pct(r.expected / r.n)} expected). ` : '',
      'In a test on 4,248 past matches the likeliest picks came in 76% of the time, as predicted. Betting on them at average odds still lost about 3%, because of the bookmaker\'s margin. 18+, only stake what you can afford to lose.'));
}

function show(v) {
  view = v;
  for (const t of ['matches', 'picks']) $(`tab-${t}`).setAttribute('aria-pressed', String(v === t));
  document.body.classList.toggle('view-picks', v === 'picks');
  if (!data) return;
  renderList();
  $('list').scrollTop = 0;
}

/** With no match open, wide screens show the picks beside the list. */
function renderHome() {
  if (!current && data) $('detail').replaceChildren(picksView());
}

/* ---------- list ---------- */

function renderList() {
  if (view === 'picks') { const top = $('list').scrollTop; $('list').replaceChildren(picksView()); $('list').scrollTop = top; return; }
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
    const live = m.off ? 'Postponed' : m.state === 'in' ? `Live ${result(m)}` : m.state === 'post' ? `Final ${result(m)}` : null;
    const b = el('button', { class: 'match', 'aria-current': String(current?.id === m.id), onclick: () => open(m.slug, m.id) },
      el('div', { class: 'top' }, el('span', {}, `${time(m)} · ${m.competition}`), live && el('b', {}, live)),
      el('div', { class: 'teams' },
        el('div', { class: 'names' }, [m.home, m.away].map((t) => el('div', {}, logo(t), el('span', {}, t.name)))),
        p && el('div', { class: 'score', title: 'Predicted score' }, p.score.split('-').map((g) => el('span', {}, g)))),
      p ? [bar(m), el('div', { class: 'nums' }, n.map((x) => el('span', {}, `${x}%`)))]
        : el('div', { class: 'small muted' }, m.state === 'pre' && !m.off ? 'No odds published yet' : 'No prediction was saved before kick-off'));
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
      el('option', { value: 'auto' }, 'Automatic (recommended)'),
      el('optgroup', { label: 'Live odds' }, data.settings.live.map((b) => el('option', { value: b }, b))),
      el('optgroup', { label: 'Updated less often' }, data.settings.bookmakers.filter((b) => !data.settings.live.includes(b)).map((b) => el('option', { value: b }, b))));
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
    : p.source === 'model' ? 'No bookmaker has odds for this match yet, so this uses past results and shots only. It will get more accurate once odds appear.'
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
    p.missing && el('p', { class: 'source warn' }, `${p.missing} has no odds for this match, so ${p.source === 'model' ? 'past results are' : `${p.label} is`} used instead.`),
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
const newsList = (list) => (list.length ? el('ul', { class: 'plain' }, list.map((n) => el('li', {},
  n.topics.slice(0, 2).map((t) => el('span', { class: 'tag topic' }, TOPIC[t])), link(n.link, n.title), el('span', { class: 'small muted' }, ` ${n.source}${n.source ? ', ' : ''}${ago(n.date)}`))))
  : el('p', { class: 'muted' }, 'No recent headlines.'));

function newsCard(d) {
  return card('Latest news', d.matchNews.length > 0 && el('div', { style: 'margin-bottom:16px' }, el('h3', {}, 'About this match'), newsList(d.matchNews)), two(d, (t) => newsList(t.news)));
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

function modelCard(d) {
  if (!d.model || d.prediction?.source !== 'odds') return null;
  const n = whole(d.model);
  const gap = Math.max(...['pHome', 'pDraw', 'pAway'].map((k) => Math.abs(d.model[k] - d.prediction[k])));
  return card('Second opinion: past results only',
    el('p', {}, `${d.home.name} ${n[0]}%, draw ${n[1]}%, ${d.away.name} ${n[2]}%. `, gap < 0.07 ? 'This agrees with the prediction above.' : 'This differs from the prediction above, often because of news that past results cannot show.'),
    el('p', { class: 'source' }, 'This does not know about news. In tests on past matches it was less accurate than the odds, so it is shown only for comparison.'));
}

function renderDetail(d, keepScroll) {
  const box = $('detail');
  const top = box.scrollTop;
  box.replaceChildren(el('div', { class: 'inner' },
    el('button', { class: 'back', onclick: () => { document.body.classList.remove('open'); current = null; history.replaceState(null, '', '#'); renderList(); renderHome(); } }, '← Back'),
    headCard(d), predictionCard(d), d.reasons.length > 0 && card('Why', el('ul', {}, d.reasons.map((r) => el('li', {}, r)))),
    lineupCard(d), absenceCard(d), newsCard(d), oddsCard(d), statsCard(d), formCard(d), modelCard(d),
    d.problems.length > 0 && el('p', { class: 'source warn' }, `Missing right now: ${d.problems.join('; ')}.`),
    el('p', { class: 'small muted' }, `Updated at ${new Date(d.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}. This page refreshes by itself. A prediction is a probability, not a certainty.`)));
  box.scrollTop = keepScroll ? top : 0;
}

/* ---------- loading ---------- */

async function loadList() {
  try { data = await api('/api/matches'); renderHeader(); renderList(); renderHome(); }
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
    renderDetail(d, $('detail').dataset.id === id);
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

$('tab-matches').addEventListener('click', () => show('matches'));
$('tab-picks').addEventListener('click', () => show('picks'));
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
setInterval(() => { if (!document.hidden) { loadList(); loadDetail(); } }, 60_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadList(); loadDetail(); } });
