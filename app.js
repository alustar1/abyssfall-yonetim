// Abyssfall admin panel. Everything shown here is guarded by Server/firestore.rules: this page holds no secret, and a
// visitor who is not on the admin list can load it but reads nothing. The apiKey below only names the project.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, setPersistence, browserSessionPersistence } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { getFirestore, doc, getDocs, setDoc, deleteDoc, collection, collectionGroup, query, orderBy, limit, where, onSnapshot, runTransaction, writeBatch } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { OWN, GOODS, SLOTS, RARITIES, LEGENDS, VERSION } from './catalog.js?v=0943b689';

const fb = initializeApp({
  apiKey: 'AIzaSyAWqFugXE3cPQNL5pj2Txq8WYem8umUjwA',
  authDomain: 'zindan-e9327.firebaseapp.com',
  projectId: 'zindan-e9327',
  appId: '1:1009415985584:web:9731227cd5b149e7705e75',
});
const auth = getAuth(fb), db = getFirestore(fb);
const $ = id => document.getElementById(id);
const now = () => Math.floor(Date.now() / 1000);
const LIVE = 330;      // seconds since the last signal that still count as online (the game signals every 150 s, and at once when it is left)
const IDLE = 60 * 60e3; // signs out after an hour without a tap

/** Builds an element. Text always goes in as text, never as HTML: player names are untrusted. */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(x => x != null));
  return e;
}
const card = (title, ...kids) => el('section', { className: 'card' }, title ? el('h2', {}, title) : null, ...kids);
const field = (name, input) => el('label', {}, name, input);

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4000);
}
function ask(text) {
  $('askText').textContent = text;
  $('ask').showModal();
  return new Promise(done => {
    $('askYes').onclick = () => { $('ask').close('yes'); };
    $('askNo').onclick = () => { $('ask').close(''); };
    $('ask').onclose = () => { done($('ask').returnValue === 'yes'); $('ask').returnValue = ''; };
  });
}
/** Runs a click's work with the button locked and any failure shown. */
const act = work => async ev => {
  const b = ev.currentTarget;
  b.disabled = true;
  try { await work(); }
  catch (e) { console.error(e); toast(e.code === 'permission-denied' ? 'Bu işlem için yetkin yok.' : 'Olmadı: ' + (e.message || e)); }
  finally { b.disabled = false; }
};
const when = s => s ? new Date(s * 1000).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '-';
const ago = s => { const d = now() - s; return d < 90 ? 'şimdi' : d < 5400 ? Math.round(d / 60) + ' dk önce' : d < 129600 ? Math.round(d / 3600) + ' sa önce' : Math.round(d / 86400) + ' gün önce'; };
const logEntry = (what, target = '', uid = '') => [doc(collection(db, 'adminlog')), { at: now(), by: auth.currentUser.email, what, target, uid }];

// ---------- sign-in ----------
$('login').onclick = act(async () => {
  await setPersistence(auth, browserSessionPersistence);
  const p = new GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  await signInWithPopup(auth, p);
});
$('logout').onclick = () => signOut(auth);
let idle;
const wake = () => { clearTimeout(idle); if (auth.currentUser) idle = setTimeout(() => signOut(auth), IDLE); };
addEventListener('pointerdown', wake); addEventListener('keydown', wake);

onAuthStateChanged(auth, async user => {
  quiet(); if (offPlayers) offPlayers(); offPlayers = players = null; $('app').hidden = true; $('gate').hidden = false; $('view').replaceChildren();
  if (!user) return;
  $('gateText').textContent = 'Yetki kontrol ediliyor…';
  try {
    await getDocs(query(collection(db, 'admins'), limit(1)));
  } catch (e) {
    $('gateText').textContent = e.code === 'permission-denied' ? user.email + ' yönetici listesinde değil.' : 'Bağlanılamadı: ' + e.message;
    await signOut(auth);
    return;
  }
  $('gateText').textContent = 'Yetkili Google hesabınla giriş yap.';
  $('gate').hidden = true; $('app').hidden = false; $('who').textContent = user.email;
  wake(); open('stats');
});

// ---------- tabs ----------
const TABS = { stats: ['Genel', stats], players: ['Oyuncular', list], gift: ['Toplu gönderim', gift], live: ['Sunucu', live], market: ['Pazar', market], bans: ['Uzaklaştırılanlar', bans], admins: ['Yöneticiler', admins], bugs: ['Hata bildirimleri', bugs], log: ['Kayıtlar', log] };
let tab, watching = [];
/** Everything on a page is live: the page's listeners end when it is left. */
const quiet = () => { watching.forEach(stop => stop()); watching = []; };
const failed = e => { console.error(e); toast(e.code === 'permission-denied' ? 'Bu bilgi için yetkin yok.' : 'Bağlantı hatası: ' + (e.message || e)); };
/** Listens to a document or query while this page is open; draw runs now and after every change. */
const watch = (what, draw) => watching.push(onSnapshot(what, draw, failed));
let pageNo = 0;
async function open(name, ...rest) {
  quiet(); tab = name; onPlayers = null; const mine = ++pageNo;
  $('tabs').replaceChildren(...Object.entries(TABS).map(([k, [t]]) => el('button', { 'aria-current': k === name || (name === 'detail' && k === 'players') ? 'page' : 'false', onclick: () => open(k) }, t)));
  $('view').replaceChildren(card(null, 'Yükleniyor…'));
  try {
    const parts = await (name === 'detail' ? detail(...rest) : TABS[name][1](...rest));
    if (mine === pageNo) $('view').replaceChildren(...[parts].flat());
  } catch (e) { console.error(e); if (mine === pageNo) $('view').replaceChildren(card('Yüklenemedi', el('p', {}, e.message))); }
}

// ---------- players ----------
let players, offPlayers, onPlayers, drawTimer;
/** All players, kept up to date by the server for as long as the panel is open; onPlayers redraws the open page. */
function load() {
  if (players) return Promise.resolve(players);
  return new Promise((done, fail) => {
    offPlayers = onSnapshot(query(collectionGroup(db, 'telemetry'), limit(5000)), snap => {
      players = snap.docs.filter(d => d.id === 'stats').map(d => ({ uid: d.ref.parent.parent.id, ...d.data() })).sort((a, b) => (b.last || 0) - (a.last || 0));
      done(players);
      clearTimeout(drawTimer); drawTimer = setTimeout(() => onPlayers && onPlayers(), 250);
    }, e => { offPlayers = null; failed(e); fail(e); });
  });
}
// Somebody who lost the connection sends no goodbye: their light goes out by the clock.
setInterval(() => onPlayers && onPlayers(), 60e3);
const online = p => p.on !== false && now() - (p.last || 0) <= LIVE;
const place = p => p.where || p.place || '-';
const tally = text => String(text || '').split('|').filter(Boolean).map(x => { const i = x.lastIndexOf(':'); return [x.slice(0, i), +x.slice(i + 1) || 0]; });
const count = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);
const day = s => new Date(s * 1000).toISOString().slice(0, 10).replaceAll('-', '');

function bars(map, { top = 12, order, unit = '' } = {}) {
  let rows = [...map];
  rows = order ? rows.sort((a, b) => order(a[0], b[0])) : rows.sort((a, b) => b[1] - a[1]).slice(0, top);
  if (!rows.length) return el('p', { className: 'dim' }, 'Henüz veri yok.');
  const max = Math.max(...rows.map(r => r[1]));
  return el('div', {}, rows.map(([k, n]) => {
    const i = el('i'); i.style.width = 100 * n / max + '%';
    return el('div', { className: 'bar' }, el('span', {}, k || '?'), el('div', {}, i), el('span', {}, (Number.isInteger(n) ? n : n.toFixed(1)) + unit));
  }));
}
const band = n => { const a = Math.floor(((n || 1) - 1) / 10) * 10 + 1; return `Sv ${a}-${a + 9}`; };
const byNumber = (a, b) => (parseInt(a.replace(/\D+/, '')) || 0) - (parseInt(b.replace(/\D+/, '')) || 0);

async function stats() {
  await load();
  const box = el('div'), draw = () => box.replaceChildren(...numbers(players));
  draw(); onPlayers = draw;
  return box;
}
/** The heroes an account played, newest day first. A game older than 2026-12-30 sends no list: its last hero stands in. */
function heroDays(p) {
  const rows = String(p.hdays || '').split(';').filter(Boolean).map(r => { const [d, name, hero, level] = r.split('|'); return { d, name, hero, level: +level || 0, uid: p.uid, email: p.email }; });
  return rows.length || !p.last || !p.name ? rows : [{ d: day(p.last), name: p.name, hero: p.hero, level: p.level || 0, uid: p.uid, email: p.email }];
}
const mailOf = uid => players.find(p => p.uid === uid)?.email || 'misafir';

function numbers(ps) {
  const t = now(), days = n => new Set(Array.from({ length: n }, (_, i) => day(t - i * 86400)));
  const played = p => String(p.days || '').split(',').filter(Boolean);
  const active = n => { const s = days(n); return ps.filter(p => played(p).some(d => s.has(d))).length; };
  const heroRows = ps.flatMap(heroDays), chars = n => { const s = days(n); return new Set(heroRows.filter(r => s.has(r.d)).map(r => r.uid + '|' + r.name + '|' + r.hero)).size; };
  // Came back exactly n days after the first day, among players old enough for that.
  const kept = n => { const old = ps.filter(p => p.first && t - p.first > (n + 1) * 86400 && t - p.first < 40 * 86400); return old.length ? '%' + Math.round(100 * old.filter(p => played(p).includes(day(p.first + n * 86400))).length / old.length) : '-'; };
  const sessions = ps.reduce((a, p) => a + (p.sessions || 0), 0), seconds = ps.reduce((a, p) => a + (p.seconds || 0), 0);
  const nums = [['Çevrimiçi', ps.filter(online).length], ['Toplam oyuncu', ps.length], ['Bugün giren hesap', active(1)], ['Bugün giren karakter', chars(1)], ['7 gün, hesap', active(7)], ['7 gün, karakter', chars(7)], ['30 gün, hesap', active(30)], ['30 gün, karakter', chars(30)],
    ['Yeni (7 gün)', ps.filter(p => t - (p.first || 0) < 7 * 86400).length], ['Ertesi gün dönen', kept(1)], ['7. gün dönen', kept(7)],
    ['Ortalama oturum', sessions ? Math.round(seconds / sessions / 60) + ' dk' : '-'], ['Satın alan', ps.filter(p => p.buys).length]];
  const quitPlace = new Map(), quitLevel = new Map(), deathPlace = new Map(), deathLevel = new Map(), reached = new Map(), packs = new Map(), heroes = new Map();
  for (const p of ps) {
    if (t - (p.last || 0) > 3 * 86400) { count(quitPlace, p.quit || p.place); count(quitLevel, band(p.level)); }
    for (const [k, n] of tally(p.dplace)) count(deathPlace, k, n);
    for (const [k, n] of tally(p.dlevel)) count(deathLevel, band(+k), n);
    for (let f = 1; f <= (p.floor || 0); f++) count(reached, 'Kat ' + f);
    for (const b of String(p.buys || '').split(',').filter(Boolean)) count(packs, b.split('@')[0]);
    if (p.hero) count(heroes, p.hero);
  }
  const hard = new Map([...deathPlace].filter(([k]) => reached.get(k)).map(([k, n]) => [k, n / reached.get(k)]));
  // The last 30 days, one bar a day.
  const daily = new Map(Array.from({ length: 30 }, (_, i) => [day(t - (29 - i) * 86400), 0]));
  for (const p of ps) for (const d of played(p)) if (daily.has(d)) daily.set(d, daily.get(d) + 1);
  const dailyHeroes = new Map([...daily.keys()].map(d => [d, heroRows.filter(r => r.d === d).length]));
  const today = heroRows.filter(r => r.d === day(t)).sort((a, b) => b.level - a.level);
  const most = Math.max(1, ...daily.values(), ...dailyHeroes.values());
  const chart = el('div', { className: 'days' }, [...daily].map(([d, n]) => { const i = el('i'), h = el('i', { className: 'hero' }), m = dailyHeroes.get(d); i.style.height = 100 * n / most + '%'; h.style.height = 100 * m / most + '%'; return el('div', { title: `${d.slice(6)}.${d.slice(4, 6)}: ${n} hesap, ${m} karakter` }, el('b', {}, i, h), el('span', {}, d.slice(6))); }));
  const here = ps.filter(online), spots = new Map(), versions = new Map(), devices = new Map();
  for (const p of here) count(spots, place(p));
  for (const p of ps) if (t - (p.last || 0) < 30 * 86400) { count(versions, p.version); count(devices, p.platform); }
  return [card(null, el('p', { className: 'on' }, '● Canlı: sayılar kendiliğinden yenilenir'), el('div', { className: 'nums' }, nums.map(([k, v]) => el('div', {}, el('b', {}, String(v)), el('span', {}, k))))),
    card('Günlük giriş (30 gün)', el('p', { className: 'dim' }, 'Parlak çubuk hesap, soluk çubuk karakter sayısı. Bir hesap aynı gün iki karakterle girerse 1 hesap, 2 karakter sayılır.'), chart),
    card(`Bugün giren karakterler (${today.length})`, el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Karakter', 'E-posta', 'Sınıf', 'Seviye'].map(h => el('th', {}, h)))),
      el('tbody', {}, today.slice(0, 200).map(r => el('tr', {}, el('td', {}, el('button', { className: 'link', onclick: () => open('detail', r.uid) }, r.name)), el('td', {}, r.email || 'misafir'), el('td', {}, r.hero), el('td', {}, String(r.level)))))))),
    el('div', { className: 'two' },
      card('Şu an neredeler', bars(spots)),
      card('Sürümler', el('p', { className: 'dim' }, 'Son 30 günde girenler'), bars(versions)),
      card('Cihaz türü', bars(devices)),
      card('Oyunu bıraktıkları seviye', el('p', { className: 'dim' }, '3 gündür girmeyenlerin son seviyesi'), bars(quitLevel, { order: byNumber })),
      card('Oyunu bıraktıkları yer', el('p', { className: 'dim' }, '3 gündür girmeyenlerin son bulunduğu yer'), bars(quitPlace)),
      card('En çok zorlanılan katlar', el('p', { className: 'dim' }, 'Kata ulaşan oyuncu başına ölüm'), bars(hard)),
      card('Seviyeye göre ölüm', bars(deathLevel, { order: byNumber })),
      card('Yere göre ölüm', bars(deathPlace)),
      card('Sınıflar', bars(heroes)),
      card('Satılan paketler', bars(packs)))];
}

const tr = x => String(x ?? '').toLocaleLowerCase('tr');
const CLASSES = ['Savaşçı', 'Büyücü', 'Nekromant', 'Veba Cadısı', 'Avcı', 'Gölge'];
const options = pairs => pairs.map(([v, t]) => el('option', { value: v }, t));

async function list() {
  await load();
  const find = el('input', { type: 'search', placeholder: 'Ad, e-posta ya da kimlik', oninput: () => draw() });
  const only = el('select', { onchange: () => draw() }, options([['on', 'Çevrimiçi'], ['all', 'Herkes'], ['day', 'Son 24 saat'], ['week', 'Son 7 gün'], ['gone', '7 gündür yok'], ['new', 'Yeni (7 gün)'], ['buyer', 'Satın alanlar']]));
  const cls = el('select', { onchange: () => draw() }, options([['', 'Bütün sınıflar'], ...CLASSES.map(c => [c, c])]));
  const order = el('select', { onchange: () => draw() }, options([['last', 'Son görülme'], ['level', 'Seviye'], ['seconds', 'Oynama süresi'], ['gems', 'Elmas'], ['gold', 'Altın'], ['deaths', 'Ölüm'], ['first', 'İlk giriş']]));
  only.value = players.some(online) ? 'on' : 'all';
  const body = el('tbody'), note = el('p', { className: 'dim' });
  const pick = p => ({ onclick: () => open('detail', p.uid), onkeydown: e => { if (e.key === 'Enter') open('detail', p.uid); } });
  const test = { on: online, all: () => true, day: p => now() - p.last < 86400, week: p => now() - p.last < 7 * 86400, gone: p => now() - p.last > 7 * 86400, new: p => now() - p.first < 7 * 86400, buyer: p => p.buys };
  function draw() {
    const q = tr(find.value.trim());
    const hit = players.filter(p => (q ? [p.name, p.email, p.uid].some(x => tr(x).includes(q)) : test[only.value](p)) && (!cls.value || p.hero === cls.value)).sort((a, b) => (b[order.value] || 0) - (a[order.value] || 0));
    note.textContent = hit.length > 200 ? hit.length + ' oyuncudan ilk 200 gösteriliyor. Aramayı daralt.' : hit.length + ' oyuncu';
    body.replaceChildren(...hit.slice(0, 200).map(p => el('tr', { className: 'pick', tabIndex: 0, ...pick(p) },
      el('td', {}, p.name || 'İsimsiz'), el('td', {}, p.email || 'misafir'), el('td', {}, p.hero || '-'), el('td', {}, String(p.level || 0)), el('td', { className: online(p) ? 'on' : '' }, online(p) ? '● ' + place(p) : ago(p.last || 0)),
      el('td', {}, num(p.gems)), el('td', {}, num(p.gold)), el('td', {}, Math.round((p.seconds || 0) / 3600) + ' sa'), el('td', {}, p.version || '-'))));
  }
  draw(); onPlayers = draw;
  return card('Oyuncular', el('div', { className: 'row' }, field('Ara', find), field('Göster', only), field('Sınıf', cls), field('Sırala', order)), note,
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Ad', 'E-posta', 'Sınıf', 'Seviye', 'Nerede', 'Elmas', 'Altın', 'Süre', 'Sürüm'].map(h => el('th', {}, h)))), body)));
}
const num = n => n == null ? '-' : Number(n).toLocaleString('tr-TR');

// ---------- sending ----------
/** The game (telemetry field push) that takes orders at once and knows every kind below. Older games know only OLD. */
const PUSH = 2, OLD = ['gems', 'gold', 'legendary', 'level', 'passive', 'mirror', 'shard', 'mats', 'scrolls'];
const KINDS = { gems: 'Elmas', gold: 'Altın', item: 'Eşya', goods: 'Malzeme, rün, taş, parşömen…', own: 'Kostüm, kanat, efekt, sığınak…', disown: 'Görünümü geri al', pass: 'Kraliyet Bileti', legendary: 'Rastgele ' + RARITIES.at(-1).toLocaleLowerCase('tr') + ' eşya', level: 'Seviyeye yükselt', passive: 'Pasif puan',
  souls: 'Ruh', dust: 'Toz', mirror: 'Ayna Taşı', shard: 'Ayna Kırığı', mats: 'Her malzemeden', scrolls: 'Her parşömenden', message: 'Mesaj', kick: 'Oyundan çıkarma', lot: 'Pazardan geri dönen' };
const LIMIT = { gems: 1e5, gold: 1e8, item: 20, goods: 1e4, legendary: 20, level: 100, passive: 500, souls: 1e6, dust: 1e6, mirror: 1e3, shard: 1e5, mats: 1e4, scrolls: 1e3 };
/** These can also be taken back: the amount goes out negative. */
const BACK = ['gems', 'gold', 'goods', 'souls', 'dust', 'mirror', 'shard'];
const parse = text => { try { return JSON.parse(text || '[]'); } catch { return []; } };
const nameOf = (table, id) => table.find(x => x[0] === id)?.[1] || id;
function describe(g) {
  const k = KINDS[g.kind] || g.kind, n = num(g.n);
  if (g.kind === 'goods') return n + ' ' + nameOf(GOODS, g.arg);
  if (g.kind === 'own' || g.kind === 'disown') return (g.kind === 'disown' ? 'Geri alındı: ' : '') + nameOf(OWN, g.arg);
  if (g.kind === 'item') { const [s, r, l] = g.arg.split('|'); return `${n} eşya: ${s < 0 ? 'rastgele tür' : SLOTS[s]}, ${RARITIES[r]}, ${+l ? 'Sv ' + l : 'oyuncunun seviyesi'}`; }
  if (g.kind === 'message') return 'Mesaj: ' + g.note;
  return ['pass', 'kick', 'lot'].includes(g.kind) ? k + (g.note ? ': ' + g.note : '') : k + ' ' + n;
}

/** The form that makes one gift. read() returns it, or tells what is missing and returns nothing. */
function composer() {
  const kind = el('select', { onchange: () => draw() }, options(Object.entries(KINDS).filter(([k]) => !['message', 'kick', 'lot'].includes(k))));
  const n = el('input', { type: 'number', min: 1, value: 1, inputMode: 'numeric' }), note = el('input', { maxLength: 120, placeholder: 'Oyuncu görür, isteğe bağlı' });
  const back = el('input', { type: 'checkbox' });
  const slot = el('select', {}, options([['-1', 'Rastgele'], ...SLOTS.map((s, i) => [i, s])])), rarity = el('select', {}, options(RARITIES.map((r, i) => [i, r]))), level = el('input', { type: 'number', min: 0, max: 100, value: 0 });
  rarity.value = String(RARITIES.length - 1);
  const find = el('input', { type: 'search', placeholder: 'Listede ara', oninput: () => fill() }), pick = el('select', { size: 8 });
  const box = el('div', { className: 'stack' });
  const table = () => kind.value === 'goods' ? GOODS : OWN;
  function fill() {
    const q = tr(find.value.trim()), hit = table().filter(x => !q || tr(x[1] + ' ' + x[2]).includes(q)), groups = [...new Set(hit.map(x => x[2]))];
    pick.replaceChildren(...groups.map(g => el('optgroup', { label: g }, options(hit.filter(x => x[2] === g)))));
    if (pick.options.length) pick.selectedIndex = 0;
  }
  function draw() {
    const k = kind.value, listed = ['goods', 'own', 'disown'].includes(k);
    if (listed) { find.value = ''; fill(); }
    box.replaceChildren(...[
      k === 'item' ? el('div', { className: 'row' }, field('Tür', slot), field('Kalite', rarity), field('Seviye (0: oyuncununki)', level)) : null,
      listed ? field('Ara', find) : null, listed ? field('Seç', pick) : null,
      LIMIT[k] ? field(k === 'level' ? 'Seviye' : 'Miktar', n) : null,
      BACK.includes(k) ? el('label', { className: 'check' }, back, 'Geri al (hesaptan düş)') : null].filter(Boolean));
    back.checked = false;
  }
  draw();
  return {
    node: el('div', { className: 'stack' }, field('Ne', kind), box, field('Not', note)),
    read() {
      const k = kind.value, g = { id: crypto.randomUUID().slice(0, 13), kind: k, n: 1, note: note.value.trim(), at: now() };
      if (LIMIT[k]) {
        const amount = Math.floor(+n.value);
        if (!(amount >= 1 && amount <= LIMIT[k])) { toast('Miktar 1 ile ' + num(LIMIT[k]) + ' arasında olmalı.'); return; }
        g.n = BACK.includes(k) && back.checked ? -amount : amount;
      }
      if (k === 'item') g.arg = [slot.value, rarity.value, Math.max(0, Math.min(100, Math.floor(+level.value) || 0))].join('|');
      if (['goods', 'own', 'disown'].includes(k)) { if (!pick.value) { toast('Listeden bir şey seç.'); return; } g.arg = pick.value; }
      return g;
    },
  };
}
/** Puts one gift, letter or order into a player's box, next to what waits there, with a line in the log. */
async function drop(p, g, what) {
  const ref = doc(db, 'inbox', p.uid);
  await runTransaction(db, async tx => {
    const old = (await tx.get(ref)).data() || {};
    const gifts = parse(old.gifts).filter(x => now() - x.at < 60 * 86400);
    gifts.push(g);
    tx.set(ref, { gifts: JSON.stringify(gifts) }, { merge: true });
    if (what) tx.set(...logEntry(what, (p.name || 'İsimsiz') + ' · ' + p.uid, p.uid));
  });
}
const knows = (p, g) => (p.push || 0) >= PUSH || (OLD.includes(g.kind) && g.n > 0);
const tooOld = 'Bu oyuncunun oyun sürümü bunu anlamıyor. Oyunu güncelleyince gönderebilirsin.';

// ---------- one player ----------
async function detail(uid) {
  await load();
  const me = () => players.find(p => p.uid === uid) || { uid };
  const ref = doc(db, 'inbox', uid);
  let box = {}, taken = new Set();
  const name = () => me().name || 'İsimsiz';

  const head = el('div'), facts = el('div', { className: 'scroll' }), gear = el('div'), sent = el('div', { className: 'scroll' }), banBox = el('div');
  const cell = v => String(v ?? '-');
  function drawPlayer() {
    const p = me();
    head.replaceChildren(el('h2', {}, name() + (p.hero ? ` · ${p.hero} Sv ${p.level}` : '')),
      el('p', { className: 'dim' }, p.email || 'misafir'),
      el('p', { className: online(p) ? 'on' : 'dim' }, online(p) ? '● Çevrimiçi · ' + place(p) : 'Çevrimdışı · ' + ago(p.last || 0)),
      ...((p.push || 0) < PUSH ? [el('p', { className: 'off' }, 'Oyunu eski sürüm. Hediyeler birkaç dakikada ulaşır, mesaj ve çıkarma çalışmaz.')] : []));
    const rows = [['Elmas', num(p.gems)], ['Altın', num(p.gold)], ['Ruh', num(p.souls)], ['Ayna Taşı / Kırığı', num(p.mirrors) + ' / ' + num(p.shards)], ['Boş pasif puan', cell(p.passive)], ['Can', num(p.hpmax)], ['Çantadaki eşya', cell(p.bag)],
      ['En derin kat', cell(p.floor)], ['Ölüm', cell(p.deaths)], ['Oynama', Math.round((p.seconds || 0) / 3600) + ' saat, ' + (p.sessions || 0) + ' oturum'], ['Ortalama oturum', p.sessions ? Math.round(p.seconds / p.sessions / 60) + ' dk' : '-'],
      ['İlk giriş', when(p.first)], ['Son görülme', when(p.last)], ['Oynadığı gün (son 40)', String(p.days || '').split(',').filter(Boolean).length], ['Parti', p.party || 'yok'], ['Satın alma', p.buys ? p.buys.split(',').map(b => b.replace('@', ' · ')).join('\n') : 'yok'],
      ['E-posta', p.email || 'misafir'], ['Cihaz', [p.device, p.platform].filter(Boolean).join(' · ')], ['Sürüm', p.version + (p.version === VERSION ? ' (güncel)' : '')], ['Dil', cell(p.lang)], ['Kimlik', p.uid]];
    facts.replaceChildren(el('table', { className: 'facts' }, rows.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, cell(v))))));
    gear.replaceChildren(p.gear ? el('ul', {}, p.gear.split('\n').map(x => el('li', {}, x))) : el('p', { className: 'dim' }, 'Kuşanılan eşya yok ya da oyun eski sürüm.'));
    deaths.replaceChildren(bars(new Map(tally(p.dplace)), { top: 8 }));
  }
  const deaths = el('div');

  const c = composer();
  const send = act(async () => {
    const g = c.read(); if (!g) return;
    const p = me();
    if (!knows(p, g)) return toast(tooOld);
    if (!await ask(`${name()} oyuncusuna ${g.n < 0 || g.kind === 'disown' ? 'uygulansın' : 'gönderilsin'} mi?\n${describe(g)}`)) return;
    await drop(p, g, (g.n < 0 || g.kind === 'disown' ? 'Geri alma · ' : 'Hediye · ') + describe(g));
    toast(online(p) ? 'Gönderildi. Oyuncunun ekranına şimdi düşüyor.' : 'Gönderildi. Oyuncu girince alır.');
  });

  const title = el('input', { maxLength: 40, value: 'YÖNETİMDEN MESAJ' }), letter = el('textarea', { maxLength: 300, placeholder: 'Oyuncunun ekranında açılacak yazı' });
  const write = act(async () => {
    const text = letter.value.trim(), p = me(), g = { id: crypto.randomUUID().slice(0, 13), kind: 'message', n: 1, note: text, arg: title.value.trim(), at: now() };
    if (!text) return toast('Mesaj boş.');
    if (!knows(p, g)) return toast(tooOld);
    await drop(p, g, 'Mesaj · ' + text); letter.value = ''; toast('Mesaj gönderildi.');
  });
  const kick = act(async () => {
    const p = me(), g = { id: crypto.randomUUID().slice(0, 13), kind: 'kick', n: 1, note: letter.value.trim(), at: now() };
    if (!knows(p, g)) return toast(tooOld);
    if (!online(p)) return toast('Oyuncu şu an oyunda değil.');
    if (!await ask(name() + ' ana menüye gönderilsin mi? Oyunu önce kaydedilir. Yazdığın mesaj neden olarak gösterilir.')) return;
    await drop(p, g, 'Oyundan çıkarıldı' + (g.note ? ' · ' + g.note : '')); letter.value = ''; toast('Oyuncu ana menüye gönderildi.');
  });

  const why = el('textarea', { maxLength: 300, placeholder: 'Oyuncunun göreceği neden' }), long = el('select', {}, options([['0.0417', '1 saat'], ['1', '1 gün'], ['3', '3 gün'], ['7', '7 gün'], ['30', '30 gün'], ['0', 'Süresiz']]));
  long.value = '1';
  const setBan = on => act(async () => {
    if (!await ask(on ? `${name()} uzaklaştırılsın mı?\n${long.selectedOptions[0].text}. Oyundaysa hemen durdurulur.` : `${name()} için uzaklaştırma kaldırılsın mı?`)) return;
    const b = writeBatch(db);
    b.set(ref, on ? { ban: true, banText: why.value.trim(), banUntil: +long.value ? Math.floor(now() + long.value * 86400) : 0, banAt: now(), banBy: auth.currentUser.email, name: name() } : { ban: false }, { merge: true });
    b.set(...logEntry(on ? 'Uzaklaştırma · ' + long.selectedOptions[0].text + (why.value.trim() ? ' · ' + why.value.trim() : '') : 'Uzaklaştırma kaldırıldı', name() + ' · ' + uid, uid));
    await b.commit();
    toast(on ? 'Uzaklaştırıldı.' : 'Uzaklaştırma kaldırıldı.');
  });
  function drawBox() {
    const banned = barred(box);
    banBox.replaceChildren(el('p', { className: banned ? 'off' : 'on' }, banned ? 'Uzaklaştırılmış' + (box.banUntil ? ', bitiş ' + when(box.banUntil) : ', süresiz') + (box.banText ? '\n' + box.banText : '') : 'Uzaklaştırma yok'),
      field('Neden', why), field('Süre', long), el('div', { className: 'row' }, el('button', { className: 'bad', onclick: setBan(true) }, banned ? 'Süreyi güncelle' : 'Uzaklaştır'), banned ? el('button', { className: 'main', onclick: setBan(false) }, 'Kaldır') : null));
    const gifts = parse(box.gifts).reverse();
    const pull = g => act(async () => {
      if (!await ask('Henüz alınmadı. Geri çekilsin mi?\n' + describe(g))) return;
      await runTransaction(db, async tx => { const old = (await tx.get(ref)).data() || {}; tx.set(ref, { gifts: JSON.stringify(parse(old.gifts).filter(x => x.id !== g.id)) }, { merge: true }); tx.set(...logEntry('Geri çekildi · ' + describe(g), name() + ' · ' + uid, uid)); });
    });
    sent.replaceChildren(gifts.length ? el('table', {}, gifts.map(g => { const ok = taken.has(g.id); return el('tr', {}, el('td', {}, when(g.at)), el('td', { className: 'wrap' }, describe(g)), el('td', { className: ok ? 'on' : 'dim' }, ok ? '✓ ulaştı' : 'bekliyor'), el('td', {}, ok ? null : el('button', { onclick: pull(g) }, 'Geri çek'))); })) : el('p', { className: 'dim' }, 'Henüz bir şey gönderilmedi.'));
  }

  const notes = el('textarea', { maxLength: 2000, placeholder: 'Yalnız yöneticiler görür' }), nref = doc(db, 'adminnotes', uid);
  const keep = act(async () => { await setDoc(nref, { text: notes.value, by: auth.currentUser.email, at: now() }); toast('Not kaydedildi.'); });
  const past = el('div', { className: 'scroll' });

  drawPlayer(); drawBox(); onPlayers = drawPlayer;
  watch(ref, d => { box = d.data() || {}; drawBox(); });
  watch(doc(db, 'users', uid, 'meta', 'gifts'), d => { taken = new Set((d.data()?.got || '').split(',')); drawBox(); });
  watch(nref, d => { if (document.activeElement !== notes) notes.value = d.data()?.text || ''; });
  watch(query(collection(db, 'adminlog'), where('uid', '==', uid), limit(200)), snap => {
    const rows = snap.docs.map(d => d.data()).sort((a, b) => b.at - a.at);
    past.replaceChildren(rows.length ? el('table', {}, rows.map(r => el('tr', {}, el('td', {}, when(r.at)), el('td', { className: 'wrap' }, r.what), el('td', { className: 'dim' }, r.by)))) : el('p', { className: 'dim' }, 'Kayıt yok.'));
  });
  return [el('div', { className: 'row' }, el('button', { onclick: () => open('players') }, '← Oyuncular')), card(null, head),
    el('div', { className: 'two' },
      card('Gönder ya da geri al', c.node, el('div', { className: 'row end' }, el('button', { className: 'main', onclick: send }, 'Uygula'))),
      el('div', { className: 'stack' },
        card('Mesaj', el('div', { className: 'stack' }, field('Başlık', title), field('Yazı', letter), el('div', { className: 'row' }, el('button', { className: 'main', onclick: write }, 'Mesaj gönder'), el('button', { className: 'bad', onclick: kick }, 'Oyundan çıkar')))),
        card('Uzaklaştırma', banBox))),
    card('Gönderilenler', sent),
    el('div', { className: 'two' }, card('Bilgiler', facts), el('div', { className: 'stack' }, card('Kuşandıkları', gear), card('Nerede ölüyor', deaths), card('Yönetici notu', el('div', { className: 'stack' }, notes, el('button', { onclick: keep }, 'Notu kaydet'))))),
    card('Bu oyuncuya yapılan işlemler', past)];
}
const barred = b => b.ban && (!b.banUntil || b.banUntil > now());

// ---------- to many players ----------
async function gift() {
  await load();
  const what = el('select', { onchange: () => draw() }, options([['gift', 'Hediye'], ['message', 'Mesaj']])), c = composer();
  const title = el('input', { maxLength: 40, value: 'YÖNETİMDEN MESAJ' }), letter = el('textarea', { maxLength: 300 });
  const who = el('select', { onchange: () => draw() }, options([['every', 'Herkes (sonradan girenler de alır)'], ['on', 'Şu an çevrimiçi olanlar'], ['some', 'Seçtiklerim (ölçüte göre)']]));
  const days = el('select', {}, options([['1', '1 gün'], ['3', '3 gün'], ['7', '7 gün'], ['30', '30 gün']])); days.value = '7';
  const from = el('input', { type: 'number', min: 1, max: 100, value: 1, oninput: () => tell() }), to = el('input', { type: 'number', min: 1, max: 100, value: 100, oninput: () => tell() });
  const cls = el('select', { onchange: () => tell() }, options([['', 'Bütün sınıflar'], ...CLASSES.map(x => [x, x])])), seen = el('select', { onchange: () => tell() }, options([['1', 'Son 24 saat'], ['7', 'Son 7 gün'], ['30', 'Son 30 gün'], ['9999', 'Hepsi']])), buyer = el('input', { type: 'checkbox', onchange: () => tell() });
  seen.value = '7';
  const box = el('div', { className: 'stack' }), text = el('div', { className: 'stack' }), count = el('p', { className: 'dim' });
  const chosen = () => players.filter(p => who.value === 'on' ? online(p) : now() - (p.last || 0) < seen.value * 86400 && (p.level || 0) >= +from.value && (p.level || 0) <= +to.value && (!cls.value || p.hero === cls.value) && (!buyer.checked || p.buys));
  const tell = () => { const hit = chosen(); count.textContent = who.value === 'every' ? 'Güncel sürümü olan bütün oyuncular bir kez alır.' : hit.length + ' oyuncu' + (hit.some(p => (p.push || 0) < PUSH) ? `, ${hit.filter(p => (p.push || 0) < PUSH).length} tanesi eski sürüm` : ''); };
  function draw() {
    text.replaceChildren(...(what.value === 'gift' ? [c.node] : [field('Başlık', title), field('Yazı', letter)]));
    box.replaceChildren(...(who.value === 'every' ? [field('Ne kadar süre alınabilir', days)] : who.value === 'some' ? [el('div', { className: 'row' }, field('En az seviye', from), field('En çok seviye', to)), el('div', { className: 'row' }, field('Sınıf', cls), field('Görülme', seen)), el('label', { className: 'check' }, buyer, 'Yalnız satın alanlar')] : []));
    tell();
  }
  draw(); onPlayers = tell;
  const conf = doc(db, 'live', 'config'), running = el('div', { className: 'scroll' });
  const send = act(async () => {
    const g = what.value === 'gift' ? c.read() : { id: crypto.randomUUID().slice(0, 13), kind: 'message', n: 1, note: letter.value.trim(), arg: title.value.trim(), at: now() };
    if (!g) return;
    if (g.kind === 'message' && !g.note) return toast('Mesaj boş.');
    if (who.value === 'every') {
      if (g.n < 0 || g.kind === 'disown') return toast('Herkesten geri alma yapılamaz.');
      if (!await ask('Bütün oyunculara gönderilsin mi?\n' + describe(g))) return;
      g.until = now() + days.value * 86400;
      await runTransaction(db, async tx => {
        const all = parse((await tx.get(conf)).data()?.giftAll).filter(x => x.until > now());
        all.push(g); tx.set(conf, { giftAll: JSON.stringify(all) }, { merge: true }); tx.set(...logEntry('Herkese · ' + describe(g)));
      });
      return toast('Gönderildi. Oyundaki herkesin ekranına şimdi düşüyor.');
    }
    const hit = chosen().filter(p => knows(p, g));
    if (!hit.length) return toast('Bunu alabilecek oyuncu yok.');
    if (hit.length > 1000) return toast('Bir seferde en çok 1000 oyuncu. Ölçütü daralt ya da "Herkes" seç.');
    if (!await ask(`${hit.length} oyuncuya ${g.n < 0 || g.kind === 'disown' ? 'uygulansın' : 'gönderilsin'} mi?\n${describe(g)}`)) return;
    let done = 0; const missed = [];
    const queue = [...hit];
    await Promise.all(Array.from({ length: 10 }, async () => { for (let p; (p = queue.pop());) { try { await drop(p, g); done++; } catch (e) { console.error(e); missed.push(p.name || p.uid); } } }));
    await setDoc(...logEntry(`Toplu · ${describe(g)}`, done + ' oyuncu'));
    toast(missed.length ? `${done} oyuncuya gitti, ${missed.length} oyuncuya gitmedi: ${missed.slice(0, 5).join(', ')}` : done + ' oyuncuya gönderildi.');
  });
  watch(conf, d => {
    const all = parse(d.data()?.giftAll).filter(x => x.until > now()).reverse();
    const end = g => act(async () => { if (!await ask('Dağıtım bitsin mi? Almış olanlarda kalır.\n' + describe(g))) return; await runTransaction(db, async tx => { tx.set(conf, { giftAll: JSON.stringify(parse((await tx.get(conf)).data()?.giftAll).filter(x => x.id !== g.id)) }, { merge: true }); tx.set(...logEntry('Herkese dağıtım bitirildi · ' + describe(g))); }); });
    running.replaceChildren(all.length ? el('table', {}, all.map(g => el('tr', {}, el('td', {}, when(g.at)), el('td', { className: 'wrap' }, describe(g)), el('td', { className: 'dim' }, 'bitiş ' + when(g.until)), el('td', {}, el('button', { onclick: end(g) }, 'Bitir'))))) : el('p', { className: 'dim' }, 'Süren dağıtım yok.'));
  });
  return [el('div', { className: 'two' }, card('Ne gidecek', el('div', { className: 'stack' }, field('Tür', what), text)), card('Kime', el('div', { className: 'stack' }, field('Alıcı', who), box, count, el('button', { className: 'main', onclick: send }, 'Gönder')))), card('Herkese süren dağıtımlar', running)];
}

// ---------- server ----------
const SECTIONS = { auction: 'Müzayede', trade: 'Oyuncular arası takas', party: 'Parti ekranı', store: 'Mağaza' };
/** Everything a rate can be set for: the panel's goods, then gear by slot, rarity and name. */
const DROPS = [...GOODS, ['map|', 'Atlas haritası', 'Harita'], ['jewel|', 'Mücevher', 'Diğer'], ['tablet|', 'Tablet', 'Diğer'], ['stone|0', 'Ayna Taşı', 'Diğer'], ['stone|1', 'Ayna Kırığı', 'Diğer'], ['gold|', 'Altın', 'Diğer'],
  ...SLOTS.map((n, i) => ['slot|' + i, 'Her ' + n, 'Ekipman türü']), ...RARITIES.map((n, i) => ['rarity|' + i, 'Her ' + n + ' ekipman', 'Ekipman derecesi']), ...LEGENDS.map(n => ['legend|' + n, n, 'Adlı efsane'])];
const readDrops = text => new Map(String(text || '').split(';').filter(Boolean).map(x => { const i = x.lastIndexOf(':'); return [x.slice(0, i), +x.slice(i + 1)]; }));
const STEPS = [0, 10, 25, 50, 75, 100, 125, 150, 200, 300, 500, 750, 1000];

/** Shuts, opens, raises or lowers the fall of any item. The rates live in live/config, which every running game listens to. */
function dropCard(save) {
  let rates = new Map();
  const find = el('input', { type: 'search', placeholder: 'Eşya adı', oninput: () => draw() });
  const group = el('select', { onchange: () => draw() }, options([['set', 'Değiştirilmiş olanlar'], ['', 'Bütün eşyalar'], ...[...new Set(DROPS.map(d => d[2]))].map(g => [g, g])]));
  const body = el('tbody'), note = el('p', { className: 'dim' });
  const put = (key, name, pct) => act(async () => {
    const next = new Map(rates); pct === 100 ? next.delete(key) : next.set(key, pct);
    await save({ drops: [...next].map(([k, v]) => k + ':' + v).join(';') }, `Düşme oranı · ${name} · ` + (pct ? '%' + pct : 'kapalı'));
  });
  function draw() {
    const q = tr(find.value.trim());
    const hit = DROPS.filter(([k, n, g]) => q ? tr(n).includes(q) : group.value === 'set' ? rates.has(k) : !group.value || g === group.value);
    note.textContent = hit.length ? hit.length + ' eşya' : q ? 'Bu adda eşya yok' : 'Değiştirilmiş oran yok. Eşya ara ya da tür seç.';
    body.replaceChildren(...hit.slice(0, 200).map(([k, n, g]) => {
      const v = rates.get(k) ?? 100, less = [...STEPS].reverse().find(s => s < v), more = STEPS.find(s => s > v);
      return el('tr', {}, el('td', {}, n), el('td', { className: 'dim' }, g), el('td', { className: v === 0 ? 'off' : v === 100 ? 'dim' : 'on' }, v === 0 ? 'kapalı' : v === 100 ? 'normal' : '%' + v),
        el('td', {}, el('div', { className: 'row tight' }, el('button', { className: v ? 'bad' : 'main', onclick: put(k, n, v ? 0 : 100) }, v ? 'Kapat' : 'Aç'),
          el('button', { disabled: !less, title: 'Azalt', onclick: put(k, n, less) }, '−'), el('button', { disabled: more == null, title: 'Artır', onclick: put(k, n, more) }, '+'),
          el('button', { disabled: v === 100, onclick: put(k, n, 100) }, 'Normal'))));
    }));
  }
  const reset = act(async () => { if (rates.size && await ask('Bütün düşme oranları normale dönsün mü?')) await save({ drops: '' }, 'Düşme oranları sıfırlandı'); });
  const box = card('Eşya düşme oranları', el('p', { className: 'dim' }, 'Değişiklik oyundaki herkese hemen ulaşır, çıkıp girmek gerekmez. %100 oyunun kendi oranıdır, kapalı eşya hiç düşmez. Mağaza, müzayede ve hediyeler etkilenmez.'),
    el('div', { className: 'row' }, field('Ara', find), field('Göster', group), el('button', { onclick: reset }, 'Hepsini normale al')), note, el('div', { className: 'scroll tall' }, el('table', {}, body)));
  box.classList.add('wide'); box.show = text => { rates = readDrops(text); draw(); };
  return box;
}

async function live() {
  const ref = doc(db, 'live', 'config');
  let c = {};
  const save = async (data, what) => { const b = writeBatch(db); b.set(ref, data, { merge: true }); b.set(...logEntry(what)); await b.commit(); toast('Kaydedildi. Oyundaki herkese şu an ulaştı.'); };
  const drops = dropCard(save);
  const local = s => new Date(s * 1000 - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  const running = () => (c.eventUntil || 0) > now() && (c.xpPct || c.dropPct || c.goldPct);

  const state = el('p'), flipper = el('button', { onclick: act(async () => {
    if (!await ask(c.closed ? 'Sunucu açılsın mı?' : 'Sunucu kapatılsın mı? Çevrimiçi oyuncuların oyunu kaydedilip hemen durdurulur.')) return;
    await save({ closed: !c.closed, closedText: text.value.trim() }, c.closed ? 'Sunucu açıldı' : 'Sunucu kapatıldı');
  }) });
  const text = el('textarea', { maxLength: 300, placeholder: 'Sunucu bakımda. Kısa süre sonra yeniden dene.' });

  const sections = el('div', { className: 'stack' });
  const least = el('input', { maxLength: 12, placeholder: 'Boş: sınır yok', inputMode: 'decimal' });
  const setLeast = act(async () => {
    const v = least.value.trim();
    if (v && !/^\d+(\.\d+){0,3}$/.test(v)) return toast('Sürüm 1.4.2 gibi yazılmalı.');
    if (!await ask(v ? `${v} sürümünden eski oyunlar durdurulup güncelleme istensin mi? Mağazada bu sürüm yayında olmalı.` : 'Sürüm sınırı kaldırılsın mı?')) return;
    await save({ minVersion: v }, v ? 'En düşük sürüm · ' + v : 'Sürüm sınırı kaldırıldı');
  });

  const ename = el('input', { maxLength: 60, placeholder: 'Hafta sonu etkinliği' }), pct = () => el('input', { type: 'number', min: 0, max: 1000, value: 0 }), xp = pct(), dropp = pct(), gold = pct();
  const from = el('input', { type: 'datetime-local' }), until = el('input', { type: 'datetime-local' }), evState = el('p'), evStop = el('button', { className: 'bad', onclick: act(async () => { if (await ask('Etkinlik şimdi bitirilsin mi?')) await save({ eventUntil: now() }, 'Etkinlik bitirildi'); }) }, 'Bitir');
  const start = act(async () => {
    const a = Math.floor(new Date(from.value) / 1000), b = Math.floor(new Date(until.value) / 1000), [x, d, g] = [xp, dropp, gold].map(i => Math.floor(+i.value));
    if (!(b > a && b > now())) return toast('Bitiş, başlangıçtan ve şimdiden sonra olmalı.');
    if (![x, d, g].every(v => v >= 0 && v <= 1000) || x + d + g === 0) return toast('Yüzdelerden en az biri 1 ile 1000 arasında olmalı.');
    const say = `+%${x} deneyim, +%${d} eşya düşmesi, +%${g} altın`;
    if (!await ask(`Etkinlik kaydedilsin mi?\n${say}\n${when(a)} - ${when(b)}`)) return;
    await save({ eventName: ename.value.trim(), xpPct: x, dropPct: d, goldPct: g, eventFrom: a, eventUntil: b }, `Etkinlik · ${say} · ${when(a)} - ${when(b)}`);
  });

  const title = el('input', { maxLength: 40, value: 'DUYURU' }), news = el('textarea', { maxLength: 160, placeholder: 'Bütün oyuncuların ekranında çıkacak yazı' }), newsState = el('p');
  const hours = el('select', {}, options([['1', '1 saat'], ['6', '6 saat'], ['24', '1 gün'], ['72', '3 gün'], ['168', '1 hafta']])); hours.value = '24';
  const tell = act(async () => {
    const body = news.value.trim();
    if (!body) return toast('Duyuru yazısı boş.');
    if (!await ask('Bu duyuru bütün oyunculara gösterilsin mi?\n\n' + body)) return;
    await save({ newsId: String(Date.now()), newsTitle: title.value.trim(), newsText: body, newsUntil: now() + hours.value * 3600 }, 'Duyuru · ' + body); news.value = '';
  });
  const hush = el('button', { onclick: act(async () => { await save({ newsUntil: 0 }, 'Duyuru kaldırıldı'); }) }, 'Kaldır');

  let first = true;
  await new Promise((done, fail) => watching.push(onSnapshot(ref, snap => {
    c = snap.data() || {};
    state.className = c.closed ? 'off' : 'on'; state.textContent = c.closed ? 'Kapalı' : 'Açık'; flipper.className = c.closed ? 'main' : 'bad'; flipper.textContent = c.closed ? 'Sunucuyu aç' : 'Sunucuyu kapat';
    const off = new Set(String(c.off || '').split(',').filter(Boolean));
    sections.replaceChildren(...Object.entries(SECTIONS).map(([k, t]) => el('div', { className: 'switch' }, el('span', {}, t), el('span', { className: off.has(k) ? 'off' : 'on' }, off.has(k) ? 'kapalı' : 'açık'),
      el('button', { onclick: act(async () => { if (!await ask(`${t} ${off.has(k) ? 'açılsın' : 'kapatılsın'} mı?`)) return; const n = new Set(off); off.has(k) ? n.delete(k) : n.add(k); await save({ off: [...n].join(',') }, `${t} ${off.has(k) ? 'açıldı' : 'kapatıldı'}`); }) }, off.has(k) ? 'Aç' : 'Kapat'))));
    evState.className = running() ? 'on' : 'dim'; evState.textContent = running() ? `Kayıtlı: +%${c.xpPct || 0} deneyim, +%${c.dropPct || 0} düşme, +%${c.goldPct || 0} altın, ${when(c.eventFrom)} - ${when(c.eventUntil)}` : 'Etkinlik yok'; evStop.hidden = !running();
    drops.show(c.drops);
    const newsOn = (c.newsUntil || 0) > now() && c.newsText;
    newsState.className = newsOn ? 'on' : 'dim'; newsState.textContent = newsOn ? `Yayında: ${c.newsText} (bitiş ${when(c.newsUntil)})` : 'Yayında duyuru yok'; hush.hidden = !newsOn;
    if (first) { // what somebody is typing is never overwritten
      first = false; text.value = c.closedText || ''; least.value = c.minVersion || ''; ename.value = c.eventName || ''; xp.value = c.xpPct || 0; dropp.value = c.dropPct || 0; gold.value = c.goldPct || 0;
      from.value = local(running() ? c.eventFrom : now()); until.value = local(running() ? c.eventUntil : now() + 2 * 86400);
    }
    done();
  }, e => { failed(e); fail(e); })));

  return el('div', { className: 'two' }, drops,
    card('Sunucu', el('div', { className: 'stack' }, state, field('Kapalıyken görünecek yazı', text), flipper)),
    card('Bölümler', el('p', { className: 'dim' }, 'Sorun çıkan bir bölümü oyunu kapatmadan durdurur. Satılan ilanların kazancı kapalıyken de alınır.'), sections),
    card('Etkinlik', el('div', { className: 'stack' }, evState, field('Ad', ename), el('div', { className: 'row' }, field('Deneyim +%', xp), field('Eşya düşmesi +%', dropp), field('Altın +%', gold)), el('div', { className: 'row' }, field('Başlangıç', from), field('Bitiş', until)),
      el('div', { className: 'row' }, el('button', { className: 'main', onclick: start }, 'Etkinliği kaydet'), evStop))),
    card('Duyuru', el('div', { className: 'stack' }, newsState, field('Başlık', title), field('Yazı', news), field('Yayında kalsın', hours), el('div', { className: 'row' }, el('button', { className: 'main', onclick: tell }, 'Yayınla'), hush))),
    card('En düşük sürüm', el('div', { className: 'stack' }, el('p', { className: 'dim' }, 'Daha eski oyunlar durur ve mağazadan güncelleme ister. Şu anki sürüm: ' + VERSION), field('Sürüm', least), el('button', { onclick: setLeast }, 'Kaydet'))));
}

// ---------- auction house ----------
const COIN = { mirror: 'Ayna Taşı', shard: 'Ayna Kırığı' };
const priceOf = l => num(l.price) + ' ' + (COIN[l.coinKind || 'mirror'] || nameOf(GOODS, l.coinKind + '|' + (l.coinData || '')));
async function market() {
  await load();
  const state = el('select', { onchange: () => draw() }, options([['open', 'Satışta'], ['sold', 'Satılmış'], ['cancelled', 'Kaldırılmış'], ['', 'Hepsi']])), find = el('input', { type: 'search', placeholder: 'Eşya ya da satıcı', oninput: () => draw() });
  const body = el('tbody'), note = el('p', { className: 'dim' });
  let lots = [];
  const who = uid => { const p = players.find(x => x.uid === uid); return p?.name ? p.name + (p.email ? ' · ' + p.email : '') : uid ? uid.slice(0, 8) : '-'; };
  const off = l => act(async () => {
    const seller = players.find(p => p.uid === l.seller) || { uid: l.seller, name: l.sellerName };
    if (!((seller.push || 0) >= PUSH)) return toast('Satıcının oyunu eski sürüm: eşyası geri verilemez, ilan kaldırılamaz.');
    if (!await ask(`"${l.title}" pazardan kaldırılsın mı? Eşya satıcıya geri verilir.`)) return;
    const ref = doc(db, 'auction', l.id), box = doc(db, 'inbox', l.seller);
    // The lot goes and its goods go back in one step: neither can happen alone.
    await runTransaction(db, async tx => {
      const fresh = (await tx.get(ref)).data(), old = (await tx.get(box)).data() || {};
      if (fresh?.state !== 'open') throw new Error('İlan bu arada satılmış ya da kaldırılmış.');
      const gifts = parse(old.gifts).filter(x => now() - x.at < 60 * 86400);
      gifts.push({ id: 'lot-' + l.id.slice(0, 20), kind: 'lot', n: fresh.count || 1, note: 'İlanın yönetim tarafından kaldırıldı', arg: fresh.kind + '|' + (fresh.data || ''), at: now() });
      tx.update(ref, { state: 'cancelled', op: 'admin' }); tx.set(box, { gifts: JSON.stringify(gifts) }, { merge: true }); tx.set(...logEntry('İlan kaldırıldı · ' + l.title, (l.sellerName || '') + ' · ' + l.seller, l.seller));
    });
    toast('İlan kaldırıldı, eşya satıcıya döndü.');
  });
  function draw() {
    const q = tr(find.value.trim()), hit = lots.filter(l => (!state.value || l.state === state.value) && (!q || tr(l.title).includes(q) || tr(l.sellerName).includes(q)));
    note.textContent = hit.length + ' ilan';
    body.replaceChildren(...hit.slice(0, 300).map(l => el('tr', {}, el('td', {}, (l.count > 1 ? l.count + ' × ' : '') + l.title), el('td', {}, priceOf(l)), el('td', {}, el('button', { className: 'link', onclick: () => open('detail', l.seller) }, l.sellerName || who(l.seller))),
      el('td', {}, l.buyer ? el('button', { className: 'link', onclick: () => open('detail', l.buyer) }, who(l.buyer)) : '-'), el('td', {}, when(l.created)), el('td', { className: l.state === 'open' ? 'on' : 'dim' }, { open: 'satışta', sold: l.collected ? 'satıldı, kazanç alındı' : 'satıldı', cancelled: 'kaldırıldı' }[l.state] || l.state), el('td', {}, l.state === 'open' ? el('button', { className: 'bad', onclick: off(l) }, 'Kaldır') : null))));
  }
  watch(query(collection(db, 'auction'), orderBy('created', 'desc'), limit(500)), snap => { lots = snap.docs.map(d => ({ id: d.id, ...d.data() })); draw(); });
  return card('Müzayede', el('div', { className: 'row' }, field('Ara', find), field('Durum', state)), note, el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Eşya', 'Fiyat', 'Satıcı', 'Alıcı', 'Açılış', 'Durum', ''].map(h => el('th', {}, h)))), body)));
}

// ---------- barred players ----------
async function bans() {
  await load();
  const body = el('tbody'), note = el('p', { className: 'dim' });
  watch(query(collection(db, 'inbox'), where('ban', '==', true)), snap => {
    const rows = snap.docs.map(d => ({ uid: d.id, ...d.data() })).filter(barred).sort((a, b) => (b.banAt || 0) - (a.banAt || 0));
    note.textContent = rows.length ? rows.length + ' oyuncu' : 'Uzaklaştırılmış oyuncu yok.';
    const free = r => act(async () => {
      if (!await ask('Uzaklaştırma kaldırılsın mı?')) return;
      const b = writeBatch(db); b.set(doc(db, 'inbox', r.uid), { ban: false }, { merge: true }); b.set(...logEntry('Uzaklaştırma kaldırıldı', (r.name || '') + ' · ' + r.uid, r.uid)); await b.commit(); toast('Kaldırıldı.');
    });
    body.replaceChildren(...rows.map(r => el('tr', {}, el('td', {}, el('button', { className: 'link', onclick: () => open('detail', r.uid) }, players.find(p => p.uid === r.uid)?.name || r.name || r.uid)), el('td', { className: 'wrap' }, r.banText || '-'), el('td', {}, when(r.banAt)), el('td', {}, r.banUntil ? when(r.banUntil) : 'süresiz'), el('td', { className: 'dim' }, r.banBy || '-'), el('td', {}, el('button', { onclick: free(r) }, 'Kaldır')))));
  });
  return card('Uzaklaştırılanlar', note, el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Oyuncu', 'Neden', 'Başlangıç', 'Bitiş', 'Yönetici', ''].map(h => el('th', {}, h)))), body)));
}

// ---------- bug reports ----------
async function bugs() {
  await load();
  const find = el('input', { type: 'search', placeholder: 'Yazı, oyuncu, cihaz ya da sürüm', oninput: () => draw() });
  const which = el('select', { onchange: () => draw() }, [['open', 'Bekleyenler'], ['done', 'Çözülenler'], ['all', 'Hepsi']].map(([v, n]) => el('option', { value: v }, n)));
  const note = el('p', { className: 'dim' }), body = el('div'), shown = new Set();
  let rows = [];
  const mark = (r, open) => act(async () => {
    const b = writeBatch(db);
    b.set(doc(db, 'bugs', r.id), { open, doneBy: auth.currentUser.email, doneAt: now() }, { merge: true });
    b.set(...logEntry(open ? 'Hata bildirimi yeniden açıldı' : 'Hata bildirimi çözüldü', (r.name || r.by) + ' · ' + r.text.slice(0, 60), r.by));
    await b.commit();
  });
  const wipe = r => act(async () => {
    if (!await ask('Bu bildirim kalıcı olarak silinsin mi?')) return;
    const b = writeBatch(db); b.delete(doc(db, 'bugs', r.id)); b.set(...logEntry('Hata bildirimi silindi', (r.name || r.by) + ' · ' + r.text.slice(0, 60), r.by)); await b.commit(); toast('Silindi.');
  });
  function draw() {
    const q = find.value.trim().toLocaleLowerCase('tr');
    const list = rows.filter(r => which.value === 'all' || r.open === (which.value === 'open')).filter(r => !q || [r.text, r.name, r.device, r.version, r.place, r.hero].some(x => String(x || '').toLocaleLowerCase('tr').includes(q)));
    note.textContent = rows.filter(r => r.open).length + ' bekleyen, ' + rows.length + ' toplam (son 500)';
    body.replaceChildren(...list.map(r => {
      const info = el('details', { className: 'info', open: shown.has(r.id), ontoggle: e => e.currentTarget.open ? shown.add(r.id) : shown.delete(r.id) }, el('summary', {}, 'Teknik bilgiler'), el('pre', {}, r.info || ''));
      return el('article', { className: r.open ? 'bug' : 'bug done' },
        el('p', { className: 'dim' }, when(r.at) + ' · ', el('button', { className: 'link', onclick: () => open('detail', r.by) }, players.find(p => p.uid === r.by)?.name || r.name || r.by), ' · ' + [mailOf(r.by), r.hero, r.place, r.device, 'sürüm ' + r.version].filter(Boolean).join(' · ')),
        el('p', { className: 'say' }, r.text), info,
        r.open ? null : el('p', { className: 'dim' }, 'Çözüldü: ' + (r.doneBy || '-') + ' · ' + when(r.doneAt)),
        el('div', { className: 'row' }, el('button', { className: r.open ? 'main' : '', onclick: mark(r, !r.open) }, r.open ? 'Çözüldü' : 'Yeniden aç'),
          el('button', { onclick: act(async () => { await navigator.clipboard.writeText(r.text + '\n\n' + r.info); toast('Kopyalandı.'); }) }, 'Kopyala'), el('button', { className: 'bad', onclick: wipe(r) }, 'Sil')));
    }), ...(list.length ? [] : [el('p', { className: 'dim' }, 'Bildirim yok.')]));
  }
  watch(query(collection(db, 'bugs'), orderBy('at', 'desc'), limit(500)), snap => { rows = snap.docs.map(d => ({ id: d.id, ...d.data() })); draw(); });
  return card('Hata bildirimleri', note, el('div', { className: 'row' }, field('Göster', which), field('Ara', find)), body);
}

// ---------- admins and log ----------
async function admins() {
  const all = (await getDocs(collection(db, 'admins'))).docs;
  const mail = el('input', { type: 'email', placeholder: 'ornek@gmail.com', autocapitalize: 'off' });
  const add = act(async () => {
    const m = mail.value.trim().toLowerCase();
    if (!/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(m)) return toast('Geçerli bir e-posta yaz.');
    if (!await ask(m + ' yönetici olsun mu? Oyuncu bilgilerini görebilir, hediye gönderebilir ve oyuncu uzaklaştırabilir.')) return;
    await setDoc(doc(db, 'admins', m), { by: auth.currentUser.email, at: now() });
    await setDoc(...logEntry('Yönetici eklendi', m));
    open('admins');
  });
  const drop = m => act(async () => { if (await ask(m + ' yöneticilikten çıkarılsın mı?')) { await deleteDoc(doc(db, 'admins', m)); await setDoc(...logEntry('Yönetici çıkarıldı', m)); open('admins'); } });
  return card('Yöneticiler', el('p', { className: 'dim' }, 'Panel sahibi her zaman yöneticidir ve bu listede yazmaz. Ekleme ve çıkarmayı yalnız sahip yapabilir. Eklenen kişi o e-postanın Google hesabıyla girer.'),
    el('div', { className: 'row' }, field('E-posta', mail), el('button', { className: 'main', onclick: add }, 'Ekle')),
    all.length ? el('div', { className: 'scroll' }, el('table', {}, all.map(d => el('tr', {}, el('td', {}, d.id), el('td', { className: 'dim' }, when(d.data().at)), el('td', {}, el('button', { className: 'bad', onclick: drop(d.id) }, 'Çıkar')))))) : el('p', { className: 'dim' }, 'Eklenmiş başka yönetici yok.'));
}
async function log() {
  const find = el('input', { type: 'search', placeholder: 'İşlem, oyuncu ya da yönetici', oninput: () => draw() }), body = el('tbody');
  let rows = [];
  function draw() {
    const q = find.value.trim().toLocaleLowerCase('tr');
    body.replaceChildren(...rows.filter(r => !q || [r.by, r.what, r.target].some(x => String(x || '').toLocaleLowerCase('tr').includes(q))).map(r => el('tr', {}, [when(r.at), r.by, r.what, r.target || '-'].map(x => el('td', {}, x)))));
  }
  watch(query(collection(db, 'adminlog'), orderBy('at', 'desc'), limit(500)), snap => { rows = snap.docs.map(d => d.data()); draw(); });
  return card('Son 500 işlem', field('Ara', find), el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Zaman', 'Yönetici', 'İşlem', 'Kime'].map(h => el('th', {}, h)))), body)));
}
