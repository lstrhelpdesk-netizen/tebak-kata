/* Tebak Kata Multiplayer - server tanpa dependensi (hanya butuh Node.js 16+) */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const WORDS = JSON.parse(fs.readFileSync(path.join(__dirname, 'kata.json'), 'utf8'));

// Aturan poin (sama dengan prototype)
const CFG = {
  TIME: Number(process.env.GAME_TIME) || 60, // detik awal
  STREAK_1: 3,        // beruntun 3x -> bonus poin + waktu
  STREAK_2: 6,        // beruntun 6x -> Mode Api
  STREAK_POINTS: 5,
  STREAK_SECONDS: 5,
  FIRE_SECONDS: 1,
  FIRE_EXTRA_POINTS: 2,
  BONUS_LEN: 10,      // kata > 10 karakter = kata bonus (+3)
  COUNTDOWN: 3,
  GRACE_MS: 300,      // toleransi latensi jaringan
  MAX_NAME: 20,
  MAX_PLAYERS: 150,
};

const room = {
  phase: 'lobby',     // lobby | countdown | playing | finished
  category: null,
  round: 0,
  startAt: 0,
  questions: [],
  players: new Map(), // key(nama huruf kecil) -> player
  results: [],
};
const byToken = new Map();
const streams = new Set(); // { res, gm:boolean, key }
let seq = 0;
let beginTimer = null;
let gmDirty = false;

/* ---------- util ---------- */
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const normName = (s) => String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
const nameKey = (s) => s.toLocaleLowerCase('id');

function scramble(word) {
  // acak huruf saja; spasi dan tanda hubung tetap di posisinya
  const pos = [], letters = [];
  [...word].forEach((c, i) => { if (c !== ' ' && c !== '-') { pos.push(i); letters.push(c); } });
  if (new Set(letters).size < 2) return word;
  let out;
  do { out = shuffle(letters); } while (out.join('') === letters.join(''));
  const chars = [...word];
  pos.forEach((p, i) => { chars[p] = out[i]; });
  return chars.join('');
}

/* ---------- ranking ---------- */
function ranked() {
  const list = [...room.players.values()].sort((a, b) =>
    b.score - a.score || b.correct - a.correct || a.name.localeCompare(b.name, 'id'));
  let rank = 0, prev = null;
  list.forEach((p, i) => {
    if (!prev || prev.score !== p.score || prev.correct !== p.correct) rank = i + 1;
    p._rank = rank; prev = p;
  });
  return list;
}
const isConnected = (key) => { for (const s of streams) if (s.key === key) return true; return false; };

/* ---------- tampilan (view) ---------- */
function qView(p) {
  const q = room.questions[p.idx];
  return q ? { n: p.idx + 1, scrambled: q.scrambled, bonus: q.word.length > CFG.BONUS_LEN } : null;
}
function finishedCount() { let n = 0; for (const p of room.players.values()) if (p.finished) n++; return n; }

function playerView(p) {
  const v = { seq: ++seq, now: Date.now(), phase: room.phase, name: p.name, round: room.round, count: room.players.size };
  if (room.phase === 'lobby') v.players = [...room.players.values()].map((x) => x.name);
  if (room.phase !== 'lobby') v.category = room.category;
  if (room.phase === 'countdown') v.startAt = room.startAt;
  if (room.phase === 'playing') {
    Object.assign(v, { startAt: room.startAt, endsAt: p.endsAt, score: p.score, streak: p.streak, fire: p.fire, finished: p.finished });
    if (p.finished) { v.finishedCount = finishedCount(); v.total = room.players.size; } else v.question = qView(p);
  }
  if (room.phase === 'finished') {
    v.score = p.score; v.correct = p.correct; v.rank = p._rank;
    v.top = room.results.slice(0, 10).map((x) => ({ rank: x.rank, name: x.name, score: x.score, correct: x.correct }));
  }
  return v;
}

function gmView() {
  const list = ranked();
  const now = Date.now();
  let latestEnd = 0;
  for (const p of list) if (!p.finished && p.endsAt > latestEnd) latestEnd = p.endsAt;
  const ips = [];
  for (const arr of Object.values(os.networkInterfaces())) for (const i of arr || []) if (i.family === 'IPv4' && !i.internal) ips.push(`http://${i.address}:${PORT}`);
  return {
    seq: ++seq, now, phase: room.phase, category: room.category, round: room.round, startAt: room.startAt,
    categories: Object.keys(WORDS).map((k) => ({ name: k, count: WORDS[k].length })),
    gameTime: CFG.TIME, latestEnd, urls: ips,
    finishedCount: finishedCount(), total: room.players.size,
    board: list.map((p) => ({
      rank: p._rank, name: p.name, score: p.score, correct: p.correct, wrong: p.wrong, skipped: p.skipped,
      bestStreak: p.bestStreak, streak: p.streak, fire: p.fire, finished: p.finished, connected: isConnected(nameKey(p.name)),
    })),
  };
}

/* ---------- SSE ---------- */
const send = (res, event, data) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) {} };
function pushPlayer(p) { for (const s of streams) if (!s.gm && s.key === nameKey(p.name)) send(s.res, 'state', playerView(p)); }
function pushGM() { gmDirty = false; for (const s of streams) if (s.gm) send(s.res, 'state', gmView()); }
function pushAll() {
  if (room.phase === 'finished') ranked();
  for (const s of streams) {
    if (s.gm) continue;
    const p = room.players.get(s.key);
    if (p) send(s.res, 'state', playerView(p));
  }
  pushGM();
}
setInterval(() => { if (gmDirty) pushGM(); }, 1000);
setInterval(() => { for (const s of streams) { try { s.res.write(': ping\n\n'); } catch (_) {} } }, 15000);

/* ---------- logika game ---------- */
function startGame() {
  room.questions = shuffle(WORDS[room.category]).map((w) => ({ word: w, scrambled: scramble(w) }));
  room.phase = 'countdown';
  room.startAt = Date.now() + CFG.COUNTDOWN * 1000;
  for (const p of room.players.values()) {
    Object.assign(p, { score: 0, correct: 0, wrong: 0, skipped: 0, streak: 0, bestStreak: 0, fire: false, idx: 0, finished: false, finishedAt: 0, endsAt: room.startAt + CFG.TIME * 1000 });
  }
  const round = room.round;
  clearTimeout(beginTimer);
  beginTimer = setTimeout(() => { if (room.round === round && room.phase === 'countdown') { room.phase = 'playing'; pushAll(); } }, CFG.COUNTDOWN * 1000);
  pushAll();
}

function finishPlayer(p) {
  if (p.finished) return;
  p.finished = true; p.finishedAt = Date.now();
  gmDirty = true;
  if ([...room.players.values()].every((x) => x.finished)) { endGame(); return; }
  pushPlayer(p);
  // peserta yang sudah selesai ikut melihat progres "menunggu"
  for (const x of room.players.values()) if (x.finished && x !== p) pushPlayer(x);
}

function endGame() {
  if (room.phase === 'finished') return;
  const now = Date.now();
  for (const p of room.players.values()) if (!p.finished) { p.finished = true; p.finishedAt = now; }
  room.phase = 'finished';
  const list = ranked();
  room.results = list.map((p) => ({ rank: p._rank, name: p.name, score: p.score, correct: p.correct, wrong: p.wrong, skipped: p.skipped, bestStreak: p.bestStreak }));
  pushAll();
}

setInterval(() => {
  if (room.phase !== 'playing') return;
  const now = Date.now();
  for (const p of [...room.players.values()]) if (!p.finished && now >= p.endsAt + CFG.GRACE_MS) finishPlayer(p);
}, 250);

function handleAnswer(p, text, skip) {
  const now = Date.now();
  if (room.phase !== 'playing' || p.finished || now < room.startAt) return { error: 'Game belum berjalan.' };
  if (now >= p.endsAt + CFG.GRACE_MS) { finishPlayer(p); return { view: playerView(p), result: { late: true } }; }
  const q = room.questions[p.idx];
  let result;
  if (skip) {
    p.skipped++; p.streak = 0; p.fire = false;
    result = { skipped: true };
  } else if (String(text || '').trim().toUpperCase() === q.word) {
    p.streak++; p.correct++;
    if (p.streak > p.bestStreak) p.bestStreak = p.streak;
    const points = (q.word.length > CFG.BONUS_LEN ? 3 : 1) + (p.fire ? CFG.FIRE_EXTRA_POINTS : 0);
    p.score += points;
    result = { correct: true, points, event: null, bonus: 0 };
    if (p.streak === CFG.STREAK_1) {
      p.score += CFG.STREAK_POINTS; p.endsAt += CFG.STREAK_SECONDS * 1000;
      result.event = 'streak'; result.bonus = CFG.STREAK_POINTS;
    } else if (p.streak >= CFG.STREAK_2) {
      p.fire = true; p.endsAt += CFG.FIRE_SECONDS * 1000;
      result.event = 'fire';
    }
  } else {
    p.wrong++; p.streak = 0; p.fire = false;
    result = { correct: false, word: q.word };
  }
  p.idx++;
  gmDirty = true;
  if (p.idx >= room.questions.length) finishPlayer(p);
  return { view: playerView(p), result };
}

/* ---------- HTTP ---------- */
const PIN = String(process.env.GM_PIN || crypto.randomBytes(4).toString('hex').slice(0, 6));
const PIN_FROM_ENV = !!process.env.GM_PIN;
const gmOk = (req, url) => (req.headers['x-gm-pin'] || url.searchParams.get('pin') || '') === PIN;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/gm': ['gm.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/common.js': ['common.js', 'application/javascript; charset=utf-8'],
};
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((resolve) => {
  let b = ''; req.on('data', (c) => { b += c; if (b.length > 10000) req.destroy(); });
  req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (_) { resolve({}); } });
  req.on('error', () => resolve({}));
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname;

  if (req.method === 'GET' && STATIC[route]) {
    const [file, type] = STATIC[route];
    return fs.readFile(path.join(__dirname, 'public', file), (e, data) => {
      if (e) { res.writeHead(500); return res.end('Error'); }
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(data);
    });
  }

  if (req.method === 'GET' && route === '/ping') { res.writeHead(200, { 'Cache-Control': 'no-store' }); return res.end('ok'); }

  if (req.method === 'GET' && route === '/events') {
    const gm = url.searchParams.get('gm') === '1';
    let p = null;
    if (gm && !gmOk(req, url)) { await sleepMs(500); res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    if (!gm) {
      p = byToken.get(url.searchParams.get('token') || '');
      if (!p) { send(res, 'gone', {}); return res.end(); }
    }
    const s = { res, gm, key: p ? nameKey(p.name) : null };
    streams.add(s);
    send(res, 'state', gm ? gmView() : playerView(p));
    if (p) { gmDirty = true; if (p.dropTimer) { clearTimeout(p.dropTimer); p.dropTimer = null; } }
    req.on('close', () => {
      streams.delete(s);
      if (!p) return;
      gmDirty = true;
      // di lobby, peserta yang benar-benar pergi dihapus agar namanya tidak "tertahan"
      p.dropTimer = setTimeout(() => {
        if (room.phase === 'lobby' && !isConnected(nameKey(p.name)) && room.players.get(nameKey(p.name)) === p) {
          room.players.delete(nameKey(p.name)); byToken.delete(p.token); pushAll();
        }
      }, 10000);
    });
    return;
  }

  if (req.method !== 'POST') { res.writeHead(404); return res.end(); }
  const body = await readBody(req);

  /* --- peserta --- */
  if (route === '/api/join') {
    const name = normName(body.name);
    if (!name) return json(res, 400, { error: 'Nama tidak boleh kosong.' });
    if (name.length > CFG.MAX_NAME) return json(res, 400, { error: `Nama maksimal ${CFG.MAX_NAME} karakter.` });
    const key = nameKey(name);
    const existing = room.players.get(key);
    if (existing) {
      if (body.token && body.token === existing.token) return json(res, 200, { token: existing.token, name: existing.name });
      return json(res, 409, { error: `Nama "${existing.name}" sudah dipakai di room ini. Gunakan nama lain.` });
    }
    if (room.phase !== 'lobby') return json(res, 403, { error: 'Game sudah dimulai. Tunggu ronde berikutnya.' });
    if (room.players.size >= CFG.MAX_PLAYERS) return json(res, 403, { error: 'Room penuh.' });
    const p = { name, token: crypto.randomBytes(16).toString('hex'), score: 0, correct: 0, wrong: 0, skipped: 0, streak: 0, bestStreak: 0, fire: false, idx: 0, finished: false, finishedAt: 0, endsAt: 0, dropTimer: null };
    room.players.set(key, p); byToken.set(p.token, p);
    pushAll();
    return json(res, 200, { token: p.token, name: p.name });
  }
  if (route === '/api/answer' || route === '/api/skip') {
    const p = byToken.get(body.token || '');
    if (!p) return json(res, 401, { error: 'Sesi tidak dikenal.' });
    const out = handleAnswer(p, body.answer, route === '/api/skip');
    return json(res, out.error ? 400 : 200, out);
  }

  /* --- Game Master (hanya dari laptop GM) --- */
  if (route.startsWith('/api/gm/')) {
    if (!gmOk(req, url)) { await sleepMs(500); return json(res, 401, { error: 'PIN salah.' }); }
    const act = route.slice(8);
    if (act === 'check') return json(res, 200, { ok: true });
    if (act === 'category') {
      if (room.phase !== 'lobby' || !WORDS[body.category]) return json(res, 400, { error: 'Tidak valid.' });
      room.category = body.category; pushGM(); return json(res, 200, { ok: true });
    }
    if (act === 'start') {
      if (room.phase !== 'lobby') return json(res, 400, { error: 'Game sudah berjalan.' });
      if (!room.category) return json(res, 400, { error: 'Pilih kategori dulu.' });
      if (room.players.size < 1) return json(res, 400, { error: 'Belum ada peserta.' });
      startGame(); return json(res, 200, { ok: true });
    }
    if (act === 'end') { if (room.phase === 'playing' || room.phase === 'countdown') { if (room.phase === 'countdown') { room.phase = 'playing'; } endGame(); } return json(res, 200, { ok: true }); }
    if (act === 'reset') { // ronde baru, peserta tetap
      clearTimeout(beginTimer); room.phase = 'lobby'; room.category = null; room.round++; room.results = [];
      for (const p of room.players.values()) Object.assign(p, { score: 0, correct: 0, wrong: 0, skipped: 0, streak: 0, bestStreak: 0, fire: false, idx: 0, finished: false });
      pushAll(); return json(res, 200, { ok: true });
    }
    if (act === 'clear') { // kosongkan room
      clearTimeout(beginTimer);
      for (const s of streams) if (!s.gm) { send(s.res, 'gone', {}); try { s.res.end(); } catch (_) {} }
      room.players.clear(); byToken.clear(); room.phase = 'lobby'; room.category = null; room.round++; room.results = [];
      pushAll(); return json(res, 200, { ok: true });
    }
    if (act === 'kick') {
      const p = room.players.get(nameKey(normName(body.name)));
      if (!p) return json(res, 404, { error: 'Tidak ditemukan.' });
      for (const s of [...streams]) if (!s.gm && s.key === nameKey(p.name)) { send(s.res, 'gone', {}); try { s.res.end(); } catch (_) {} streams.delete(s); }
      room.players.delete(nameKey(p.name)); byToken.delete(p.token);
      if (room.phase === 'playing' && room.players.size && [...room.players.values()].every((x) => x.finished)) endGame(); else pushAll();
      return json(res, 200, { ok: true });
    }
  }
  json(res, 404, { error: 'Not found' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n=== TEBAK KATA MULTIPLAYER ===');
  console.log(`Game Master: http://localhost:${PORT}/gm   |   PIN GM: ${PIN}${PIN_FROM_ENV ? '' : '  (dibuat acak; atur tetap lewat GM_PIN)'}`);
  console.log('Peserta membuka salah satu alamat ini:');
  for (const arr of Object.values(os.networkInterfaces())) for (const i of arr || []) if (i.family === 'IPv4' && !i.internal) console.log(`   http://${i.address}:${PORT}`);
  console.log('\nTekan Ctrl+C untuk menghentikan server.\n');
});
