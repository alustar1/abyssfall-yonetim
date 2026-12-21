// Abyssfall admin panel. Everything shown here is guarded by Server/firestore.rules: this page holds no secret, and a
// visitor who is not on the admin list can load it but reads nothing. The apiKey below only names the project.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, setPersistence, browserSessionPersistence } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { getFirestore, doc, getDoc, getDocs, setDoc, deleteDoc, collection, collectionGroup, query, orderBy, limit, runTransaction, writeBatch } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const fb = initializeApp({
  apiKey: 'AIzaSyAWqFugXE3cPQNL5pj2Txq8WYem8umUjwA',
  authDomain: 'zindan-e9327.firebaseapp.com',
  projectId: 'zindan-e9327',
  appId: '1:1009415985584:web:9731227cd5b149e7705e75',
});
const auth = getAuth(fb), db = getFirestore(fb);
const $ = id => document.getElementById(id);
const now = () => Math.floor(Date.now() / 1000);
const LIVE = 330;      // seconds since the last signal that still count as online (the game signals every 150 s)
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
const logEntry = (what, target = '') => [doc(collection(db, 'adminlog')), { at: now(), by: auth.currentUser.email, what, target }];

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
  players = null; $('app').hidden = true; $('gate').hidden = false; $('view').replaceChildren();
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
const TABS = { stats: ['Genel', stats], players: ['Oyuncular', list], live: ['Sunucu', live], admins: ['Yöneticiler', admins], log: ['Kayıtlar', log] };
let tab;
async function open(name) {
  tab = name;
  $('tabs').replaceChildren(...Object.entries(TABS).map(([k, [t]]) => el('button', { 'aria-current': k === name ? 'page' : 'false', onclick: () => open(k) }, t)));
  $('view').replaceChildren(card(null, 'Yükleniyor…'));
  try {
    const parts = await TABS[name][1]();
    if (tab === name) $('view').replaceChildren(...[parts].flat());
  } catch (e) { console.error(e); if (tab === name) $('view').replaceChildren(card('Yüklenemedi', el('p', {}, e.message))); }
}

// ---------- players ----------
let players, loadedAt;
async function load(fresh) {
  if (players && !fresh) return players;
  const snap = await getDocs(query(collectionGroup(db, 'telemetry'), limit(5000)));
  loadedAt = now();
  return players = snap.docs.filter(d => d.id === 'stats').map(d => ({ uid: d.ref.parent.parent.id, ...d.data() })).sort((a, b) => (b.last || 0) - (a.last || 0));
}
const online = p => now() - (p.last || 0) <= LIVE;
const tally = text => String(text || '').split('|').filter(Boolean).map(x => { const i = x.lastIndexOf(':'); return [x.slice(0, i), +x.slice(i + 1) || 0]; });
const count = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);
const day = s => new Date(s * 1000).toISOString().slice(0, 10).replaceAll('-', '');
const refresh = () => el('div', { className: 'row' }, el('button', { onclick: act(async () => { await load(true); open(tab); }) }, 'Yenile'), el('span', { className: 'dim' }, 'Veri zamanı: ' + when(loadedAt)));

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
  const ps = await load();
  const t = now(), days = n => new Set(Array.from({ length: n }, (_, i) => day(t - i * 86400)));
  const played = p => String(p.days || '').split(',').filter(Boolean);
  const active = n => { const s = days(n); return ps.filter(p => played(p).some(d => s.has(d))).length; };
  // Came back exactly n days after the first day, among players old enough for that.
  const kept = n => { const old = ps.filter(p => p.first && t - p.first > (n + 1) * 86400 && t - p.first < 40 * 86400); return old.length ? '%' + Math.round(100 * old.filter(p => played(p).includes(day(p.first + n * 86400))).length / old.length) : '-'; };
  const sessions = ps.reduce((a, p) => a + (p.sessions || 0), 0), seconds = ps.reduce((a, p) => a + (p.seconds || 0), 0);
  const nums = [['Çevrimiçi', ps.filter(online).length], ['Toplam oyuncu', ps.length], ['Bugün', active(1)], ['Son 7 gün', active(7)], ['Son 30 gün', active(30)],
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
  return [refresh(), card(null, el('div', { className: 'nums' }, nums.map(([k, v]) => el('div', {}, el('b', {}, String(v)), el('span', {}, k))))),
    el('div', { className: 'two' },
      card('Oyunu bıraktıkları seviye', el('p', { className: 'dim' }, '3 gündür girmeyenlerin son seviyesi'), bars(quitLevel, { order: byNumber })),
      card('Oyunu bıraktıkları yer', el('p', { className: 'dim' }, '3 gündür girmeyenlerin son bulunduğu yer'), bars(quitPlace)),
      card('En çok zorlanılan katlar', el('p', { className: 'dim' }, 'Kata ulaşan oyuncu başına ölüm'), bars(hard)),
      card('Seviyeye göre ölüm', bars(deathLevel, { order: byNumber })),
      card('Yere göre ölüm', bars(deathPlace)),
      card('Sınıflar', bars(heroes)),
      card('Satılan paketler', bars(packs)))];
}

async function list() {
  await load();
  const find = el('input', { type: 'search', placeholder: 'Ad, e-posta ya da kimlik', oninput: () => draw() });
  const only = el('select', { onchange: () => draw() }, el('option', { value: 'on' }, 'Çevrimiçi'), el('option', { value: 'all' }, 'Herkes'));
  only.value = players.some(online) ? 'on' : 'all';
  const body = el('tbody'), note = el('p', { className: 'dim' });
  const pick = p => ({ onclick: () => detail(p), onkeydown: e => { if (e.key === 'Enter') detail(p); } });
  function draw() {
    const q = find.value.trim().toLocaleLowerCase('tr');
    const hit = players.filter(p => q ? [p.name, p.email, p.uid].some(x => String(x || '').toLocaleLowerCase('tr').includes(q)) : only.value === 'all' || online(p));
    note.textContent = hit.length > 200 ? hit.length + ' oyuncudan ilk 200 gösteriliyor. Aramayı daralt.' : hit.length + ' oyuncu';
    body.replaceChildren(...hit.slice(0, 200).map(p => el('tr', { className: 'pick', tabIndex: 0, ...pick(p) },
      el('td', {}, p.name || 'İsimsiz'), el('td', {}, p.hero || '-'), el('td', {}, String(p.level || 0)), el('td', {}, p.email || 'misafir'),
      el('td', {}, p.place || '-'), el('td', { className: online(p) ? 'on' : '' }, online(p) ? 'çevrimiçi' : ago(p.last || 0)))));
  }
  draw();
  return [refresh(), card('Oyuncular', el('div', { className: 'row' }, field('Ara', find), field('Göster', only)), note,
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Ad', 'Sınıf', 'Seviye', 'E-posta', 'Yer', 'Son görülme'].map(h => el('th', {}, h)))), body)))];
}

const KINDS = { gems: 'Elmas', gold: 'Altın', legendary: 'Efsanevi eşya (adet)', level: 'Seviyeye yükselt', passive: 'Pasif puan', mirror: 'Ayna Taşı', shard: 'Ayna Kırığı', mats: 'Her malzemeden', scrolls: 'Her parşömenden' };
const LIMIT = { gems: 1e5, gold: 1e8, legendary: 20, level: 100, passive: 500, mirror: 1e3, shard: 1e5, mats: 1e4, scrolls: 1e3 };
const parse = text => { try { return JSON.parse(text || '[]'); } catch { return []; } };

async function detail(p) {
  tab = 'detail';
  $('view').replaceChildren(card(null, 'Yükleniyor…'));
  const ref = doc(db, 'inbox', p.uid);
  let box = {}, got = '';
  try {
    const [a, b] = await Promise.all([getDoc(ref), getDoc(doc(db, 'users', p.uid, 'meta', 'gifts'))]);
    box = a.data() || {}; got = b.data()?.got || '';
  } catch (e) { $('view').replaceChildren(card('Yüklenemedi', el('p', {}, e.message))); return; }
  if (tab !== 'detail') return;
  const name = p.name || 'İsimsiz', taken = new Set(got.split(','));
  const banned = box.ban && (!box.banUntil || box.banUntil > now());

  const kind = el('select', {}, Object.entries(KINDS).map(([v, t]) => el('option', { value: v }, t)));
  const n = el('input', { type: 'number', min: 1, value: 1, inputMode: 'numeric' });
  const note = el('input', { maxLength: 120, placeholder: 'İsteğe bağlı' });
  const send = act(async () => {
    const amount = Math.floor(+n.value);
    if (!(amount >= 1 && amount <= LIMIT[kind.value])) return toast('Miktar 1 ile ' + LIMIT[kind.value].toLocaleString('tr-TR') + ' arasında olmalı.');
    const what = KINDS[kind.value] + ': ' + amount.toLocaleString('tr-TR');
    if (!await ask(`${name} oyuncusuna gönderilsin mi?\n${what}`)) return;
    await runTransaction(db, async tx => {
      const old = (await tx.get(ref)).data() || {};
      const gifts = parse(old.gifts).filter(g => now() - g.at < 60 * 86400);
      gifts.push({ id: crypto.randomUUID().slice(0, 13), kind: kind.value, n: amount, note: note.value.trim(), at: now() });
      tx.set(ref, { gifts: JSON.stringify(gifts) }, { merge: true });
      tx.set(...logEntry('Hediye · ' + what, name + ' · ' + p.uid));
    });
    toast('Gönderildi. Oyuncu oyundaysa birkaç dakika içinde alır.');
    detail(p);
  });

  const why = el('textarea', { maxLength: 300, value: box.banText || '', placeholder: 'Oyuncunun göreceği neden' });
  const long = el('select', {}, [['1', '1 gün'], ['7', '7 gün'], ['30', '30 gün'], ['0', 'Süresiz']].map(([v, t]) => el('option', { value: v }, t)));
  const setBan = on => act(async () => {
    if (!await ask(on ? `${name} uzaklaştırılsın mı?` : `${name} için uzaklaştırma kaldırılsın mı?`)) return;
    const b = writeBatch(db);
    b.set(ref, on ? { ban: true, banText: why.value.trim(), banUntil: +long.value ? now() + long.value * 86400 : 0 } : { ban: false }, { merge: true });
    b.set(...logEntry(on ? 'Uzaklaştırma · ' + long.selectedOptions[0].text : 'Uzaklaştırma kaldırıldı', name + ' · ' + p.uid));
    await b.commit();
    toast(on ? 'Uzaklaştırıldı.' : 'Uzaklaştırma kaldırıldı.');
    detail(p);
  });

  const facts = [['E-posta', p.email || 'misafir'], ['Sınıf', p.hero], ['Seviye', p.level], ['En derin kat', p.floor], ['Yer', p.place], ['Son görülme', online(p) ? 'çevrimiçi' : ago(p.last || 0)], ['İlk giriş', when(p.first)],
    ['Oynama', Math.round((p.seconds || 0) / 3600) + ' saat'], ['Ölüm', p.deaths], ['Satın alma', p.buys || 'yok'], ['Cihaz', p.platform], ['Sürüm', p.version], ['Kimlik', p.uid]];
  const gifts = parse(box.gifts).reverse();
  $('view').replaceChildren(el('div', { className: 'row' }, el('button', { onclick: () => open('players') }, '← Oyuncular')),
    card(name, banned ? el('p', { className: 'off' }, 'Uzaklaştırılmış' + (box.banUntil ? ', bitiş ' + when(box.banUntil) : ', süresiz')) : null,
      el('div', { className: 'scroll' }, el('table', {}, facts.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, String(v ?? '-'))))))),
    el('div', { className: 'two' },
      card('Gönder', el('div', { className: 'stack' }, el('div', { className: 'row' }, field('Ne', kind), field('Miktar', n)), field('Not', note), el('button', { className: 'main', onclick: send }, 'Gönder')),
        gifts.length ? el('div', { className: 'scroll' }, el('table', {}, gifts.map(g => el('tr', {}, el('td', {}, when(g.at)), el('td', {}, (KINDS[g.kind] || g.kind) + ' ' + g.n), el('td', { className: taken.has(g.id) ? 'on' : 'dim' }, taken.has(g.id) ? 'alındı' : 'bekliyor'))))) : null),
      card('Uzaklaştırma', el('div', { className: 'stack' }, field('Neden', why), field('Süre', long),
        el('div', { className: 'row' }, el('button', { className: 'bad', onclick: setBan(true) }, banned ? 'Güncelle' : 'Uzaklaştır'), banned ? el('button', { onclick: setBan(false) }, 'Kaldır') : null)))));
}

// ---------- server ----------
async function live() {
  const ref = doc(db, 'live', 'config'), c = (await getDoc(ref)).data() || {};
  const save = async (data, what) => { const b = writeBatch(db); b.set(ref, data, { merge: true }); b.set(...logEntry(what)); await b.commit(); toast('Kaydedildi. Oyunculara birkaç dakika içinde ulaşır.'); open('live'); };

  const text = el('textarea', { maxLength: 300, value: c.closedText || '', placeholder: 'Sunucu bakımda. Kısa süre sonra yeniden dene.' });
  const flip = act(async () => {
    if (!await ask(c.closed ? 'Sunucu açılsın mı?' : 'Sunucu kapatılsın mı? Çevrimiçi oyuncuların oyunu kaydedilip durdurulur.')) return;
    await save({ closed: !c.closed, closedText: text.value.trim() }, c.closed ? 'Sunucu açıldı' : 'Sunucu kapatıldı');
  });

  const running = (c.eventUntil || 0) > now() && (c.xpPct || c.dropPct);
  const ename = el('input', { maxLength: 60, value: c.eventName || '', placeholder: 'Hafta sonu etkinliği' });
  const xp = el('input', { type: 'number', min: 0, max: 1000, value: c.xpPct || 0 }), drop = el('input', { type: 'number', min: 0, max: 1000, value: c.dropPct || 0 });
  const local = s => new Date(s * 1000 - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  const from = el('input', { type: 'datetime-local', value: local(running ? c.eventFrom : now()) }), until = el('input', { type: 'datetime-local', value: local(running ? c.eventUntil : now() + 2 * 86400) });
  const start = act(async () => {
    const a = Math.floor(new Date(from.value) / 1000), b = Math.floor(new Date(until.value) / 1000), x = Math.floor(+xp.value), d = Math.floor(+drop.value);
    if (!(b > a && b > now())) return toast('Bitiş, başlangıçtan ve şimdiden sonra olmalı.');
    if (![x, d].every(v => v >= 0 && v <= 1000) || x + d === 0) return toast('Yüzdelerden en az biri 1 ile 1000 arasında olmalı.');
    if (!await ask(`Etkinlik kaydedilsin mi?\n+%${x} deneyim, +%${d} eşya düşmesi\n${when(a)} - ${when(b)}`)) return;
    await save({ eventName: ename.value.trim(), xpPct: x, dropPct: d, eventFrom: a, eventUntil: b }, `Etkinlik · +%${x} deneyim, +%${d} düşme · ${when(a)} - ${when(b)}`);
  });
  const stop = act(async () => { if (await ask('Etkinlik şimdi bitirilsin mi?')) await save({ eventUntil: now() }, 'Etkinlik bitirildi'); });

  const newsOn = (c.newsUntil || 0) > now() && c.newsText;
  const title = el('input', { maxLength: 40, value: 'DUYURU' }), news = el('textarea', { maxLength: 160, placeholder: 'Bütün oyuncuların ekranında çıkacak yazı' });
  const hours = el('select', {}, [['1', '1 saat'], ['6', '6 saat'], ['24', '1 gün'], ['72', '3 gün'], ['168', '1 hafta']].map(([v, t]) => el('option', { value: v }, t)));
  hours.value = '24';
  const tell = act(async () => {
    const body = news.value.trim();
    if (!body) return toast('Duyuru yazısı boş.');
    if (!await ask('Bu duyuru bütün oyunculara gösterilsin mi?\n\n' + body)) return;
    await save({ newsId: String(Date.now()), newsTitle: title.value.trim(), newsText: body, newsUntil: now() + hours.value * 3600 }, 'Duyuru · ' + body);
  });
  const hush = act(async () => { await save({ newsUntil: 0 }, 'Duyuru kaldırıldı'); });

  return el('div', { className: 'two' },
    card('Sunucu', el('div', { className: 'stack' }, el('p', { className: c.closed ? 'off' : 'on' }, c.closed ? 'Kapalı' : 'Açık'), field('Kapalıyken görünecek yazı', text), el('button', { className: c.closed ? 'main' : 'bad', onclick: flip }, c.closed ? 'Sunucuyu aç' : 'Sunucuyu kapat'))),
    card('Etkinlik', el('div', { className: 'stack' }, el('p', { className: running ? 'on' : 'dim' }, running ? `Kayıtlı: +%${c.xpPct || 0} deneyim, +%${c.dropPct || 0} düşme, ${when(c.eventFrom)} - ${when(c.eventUntil)}` : 'Etkinlik yok'), field('Ad', ename),
      el('div', { className: 'row' }, field('Deneyim +%', xp), field('Eşya düşmesi +%', drop)), el('div', { className: 'row' }, field('Başlangıç', from), field('Bitiş', until)),
      el('div', { className: 'row' }, el('button', { className: 'main', onclick: start }, 'Etkinliği kaydet'), running ? el('button', { className: 'bad', onclick: stop }, 'Bitir') : null))),
    card('Duyuru', el('div', { className: 'stack' }, el('p', { className: newsOn ? 'on' : 'dim' }, newsOn ? `Yayında: ${c.newsText} (bitiş ${when(c.newsUntil)})` : 'Yayında duyuru yok'), field('Başlık', title), field('Yazı', news), field('Yayında kalsın', hours),
      el('div', { className: 'row' }, el('button', { className: 'main', onclick: tell }, 'Yayınla'), newsOn ? el('button', { onclick: hush }, 'Kaldır') : null))));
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
  const rows = (await getDocs(query(collection(db, 'adminlog'), orderBy('at', 'desc'), limit(100)))).docs.map(d => d.data());
  return card('Son 100 işlem', rows.length ? el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Zaman', 'Yönetici', 'İşlem', 'Kime'].map(h => el('th', {}, h)))),
    el('tbody', {}, rows.map(r => el('tr', {}, [when(r.at), r.by, r.what, r.target || '-'].map(x => el('td', {}, x))))))) : el('p', { className: 'dim' }, 'Henüz işlem yok.'));
}
