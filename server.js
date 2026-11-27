/* Tebak Kata Multiplayer - server tanpa dependensi (hanya butuh Node.js 16+) */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const RAW = JSON.parse(fs.readFileSync(path.join(__dirname, 'kata.json'), 'utf8'));
const WORDS = {};
for (const k of Object.keys(RAW)) WORDS[k] = [...new Set(RAW[k].map((w) => String(w).toUpperCase().trim()).filter(Boolean))];

// Aturan poin (sama dengan prototype)
const CFG = {
  TIME: Number(process.env.GAME_TIME) || 60,
  STREAK_1: 3, STREAK_2: 6, STREAK_POINTS: 5, STREAK_SECONDS: 5, FIRE_SECONDS: 1, FIRE_EXTRA_POINTS: 2,
  BONUS_LEN: 10, COUNTDOWN: 3, GRACE_MS: 300, MAX_NAME: 20, MAX_PLAYERS: 150,
};

const room = {
  phase: 'lobby',   // lobby | countdown | playing | finished (hasil ronde) | series (juara keseluruhan)
  category: null,
  round: 0,         // penanda perubahan untuk UI
  totalRounds: 3,
  played: [],       // kategori yang sudah selesai dimainkan
  startAt: 0,
  players: new Map(),
  sorted: [],
};
const byToken = new Map();
const streams = new Set();
let seq = 0, beginTimer = null, gmDirty = false;

/* ---------- util ---------- */
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const normName = (s) => String(s || '').normalize('NFC').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
const nameKey = (s) => s.toLocaleLowerCase('id');
const sum = (arr, f) => arr.reduce((n, x) => n + f(x), 0);
const inPlay = () => room.phase === 'playing' || room.phase === 'countdown';
const totalScore = (p) => sum(p.rounds, (r) => r.score) + (inPlay() ? p.score : 0);
const totalCorrect = (p) => sum(p.rounds, (r) => r.correct) + (inPlay() ? p.correct : 0);
const freshStats = () => ({ qs: [], score: 0, correct: 0, wrong: 0, skipped: 0, streak: 0, bestStreak: 0, fire: false, idx: 0, finished: false, finishedAt: 0 });

function scramble(word) {
  const pos = [], letters = [];
  [...word].forEach((c, i) => { if (c !== ' ' && c !== '-') { pos.push(i); letters.push(c); } });
  if (new Set(letters).size < 2) return word;
  let out;
  do { out = shuffle(letters); } while (out.join('') === letters.join(''));
  const chars = [...word];
  pos.forEach((p, i) => { chars[p] = out[i]; });
  return chars.join('');
}

/* Urutan soal acak per pemain. Pola posisi kata bonus (> BONUS_LEN huruf) dibuat sama untuk semua
   pemain agar peluang poinnya setara, tetapi kata yang muncul di tiap posisi berbeda-beda. */
function makePattern(words) {
  return shuffle(words.map((w) => w.length > CFG.BONUS_LEN));
}
function buildQuestions(words, pattern) {
  const bonus = shuffle(words.filter((w) => w.length > CFG.BONUS_LEN));
  const normal = shuffle(words.filter((w) => w.length <= CFG.BONUS_LEN));
  return pattern.map((isBonus) => { const w = isBonus ? bonus.pop() : normal.pop(); return { word: w, scrambled: scramble(w) }; });
}

/* ---------- ranking ---------- */
function assignRanks(list, prop, s, c) {
  list.sort((a, b) => s(b) - s(a) || c(b) - c(a) || a.name.localeCompare(b.name, 'id'));
  let rank = 0, prev = null;
  list.forEach((p, i) => { if (!prev || s(prev) !== s(p) || c(prev) !== c(p)) rank = i + 1; p[prop] = rank; prev = p; });
  return list;
}
function computeRanks() {
  const all = [...room.players.values()];
  assignRanks(all.slice(), '_rrank', (p) => p.score, (p) => p.correct);      // peringkat ronde ini
  room.sorted = assignRanks(all, '_rank', totalScore, totalCorrect);          // peringkat total
  return room.sorted;
}
const isConnected = (key) => { for (const s of streams) if (s.key === key) return true; return false; };

/* ---------- tampilan (view) ---------- */
const qView = (p) => { const q = p.qs[p.idx]; return q ? { n: p.idx + 1, scrambled: q.scrambled, bonus: q.word.length > CFG.BONUS_LEN } : null; };
const finishedCount = () => { let n = 0; for (const p of room.players.values()) if (p.finished) n++; return n; };
const roundNo = () => room.played.length + (room.phase === 'lobby' || inPlay() ? 1 : 0);

function playerView(p) {
  const v = { seq: ++seq, now: Date.now(), phase: room.phase, name: p.name, round: room.round, count: room.players.size, roundNo: roundNo(), totalRounds: room.totalRounds };
  if (room.phase === 'lobby') v.players = [...room.players.values()].map((x) => x.name);
  if (room.phase !== 'lobby') v.category = room.category;
  if (room.phase === 'countdown') v.startAt = room.startAt;
  if (room.phase === 'playing') {
    Object.assign(v, { startAt: room.startAt, endsAt: p.endsAt, score: p.score, prevTotal: sum(p.rounds, (r) => r.score), streak: p.streak, fire: p.fire, finished: p.finished });
    if (p.finished) { v.finishedCount = finishedCount(); v.total = room.players.size; } else v.question = qView(p);
  }
  if (room.phase === 'lobby' || room.phase === 'finished' || room.phase === 'series') {
    v.myTotal = totalScore(p); v.myRank = p._rank; v.myRounds = p.rounds.map((r) => ({ category: r.category, score: r.score }));
    v.top = room.sorted.slice(0, 10).map((x) => ({ rank: x._rank, name: x.name, score: totalScore(x), correct: totalCorrect(x) }));
  }
  if (room.phase === 'finished') { v.score = p.score; v.correct = p.correct; v.roundRank = p._rrank; }
  return v;
}

function gmView() {
  const list = computeRanks();
  const ips = [];
  for (const arr of Object.values(os.networkInterfaces())) for (const i of arr || []) if (i.family === 'IPv4' && !i.internal) ips.push(`http://${i.address}:${PORT}`);
  let latestEnd = 0;
  for (const p of list) if (!p.finished && p.endsAt > latestEnd) latestEnd = p.endsAt;
  return {
    seq: ++seq, now: Date.now(), phase: room.phase, category: room.category, round: room.round, startAt: room.startAt,
    played: room.played.slice(), roundNo: roundNo(), totalRounds: room.totalRounds,
    categories: Object.keys(WORDS).map((k) => ({ name: k, count: WORDS[k].length, played: room.played.includes(k) })),
    gameTime: CFG.TIME, latestEnd, urls: ips, finishedCount: finishedCount(), total: room.players.size,
    board: list.map((p) => ({
      name: p.name, rank: p._rank, rrank: p._rrank, total: totalScore(p), totalCorrect: totalCorrect(p),
      rounds: p.rounds.map((r) => ({ c: r.category, s: r.score, k: r.correct })),
      cur: inPlay() ? p.score : null, curCorrect: p.correct, wrong: p.wrong, skipped: p.skipped, bestStreak: p.bestStreak,
      streak: p.streak, fire: p.fire, finished: p.finished, connected: isConnected(nameKey(p.name)),
    })),
  };
}

/* ---------- SSE ---------- */
const send = (res, event, data) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) {} };
function pushPlayer(p) { for (const s of streams) if (!s.gm && s.key === nameKey(p.name)) send(s.res, 'state', playerView(p)); }
function pushGM() { gmDirty = false; for (const s of streams) if (s.gm) send(s.res, 'state', gmView()); }
function pushAll() {
  computeRanks();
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
  const words = WORDS[room.category], pattern = makePattern(words);
  room.phase = 'countdown';
  room.startAt = Date.now() + CFG.COUNTDOWN * 1000;
  for (const p of room.players.values()) Object.assign(p, freshStats(), { qs: buildQuestions(words, pattern), endsAt: room.startAt + CFG.TIME * 1000 });
  const round = room.round;
  clearTimeout(beginTimer);
  beginTimer = setTimeout(() => { if (room.round === round && room.phase === 'countdown') { room.phase = 'playing'; pushAll(); } }, CFG.COUNTDOWN * 1000);
  pushAll();
}

function finishPlayer(p) {
  if (p.finished) return;
  p.finished = true; p.finishedAt = Date.now(); gmDirty = true;
  if ([...room.players.values()].every((x) => x.finished)) { endGame(); return; }
  pushPlayer(p);
  for (const x of room.players.values()) if (x.finished && x !== p) pushPlayer(x);
}

function endGame() {
  if (room.phase !== 'playing') return;
  const now = Date.now();
  for (const p of room.players.values()) {
    if (!p.finished) { p.finished = true; p.finishedAt = now; }
    p.rounds.push({ category: room.category, score: p.score, correct: p.correct, wrong: p.wrong, skipped: p.skipped, bestStreak: p.bestStreak });
  }
  room.played.push(room.category);
  room.phase = 'finished';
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
  const q = p.qs[p.idx];
  let result;
  if (skip) {
    p.skipped++; p.streak = 0; p.fire = false; result = { skipped: true };
  } else if (String(text || '').trim().toUpperCase() === q.word) {
    p.streak++; p.correct++;
    if (p.streak > p.bestStreak) p.bestStreak = p.streak;
    const points = (q.word.length > CFG.BONUS_LEN ? 3 : 1) + (p.fire ? CFG.FIRE_EXTRA_POINTS : 0);
    p.score += points;
    result = { correct: true, points, event: null, bonus: 0 };
    if (p.streak === CFG.STREAK_1) { p.score += CFG.STREAK_POINTS; p.endsAt += CFG.STREAK_SECONDS * 1000; result.event = 'streak'; result.bonus = CFG.STREAK_POINTS; }
    else if (p.streak >= CFG.STREAK_2) { p.fire = true; p.endsAt += CFG.FIRE_SECONDS * 1000; result.event = 'fire'; }
  } else {
    p.wrong++; p.streak = 0; p.fire = false; result = { correct: false, word: q.word };
  }
  p.idx++; gmDirty = true;
  if (p.idx >= p.qs.length) finishPlayer(p);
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
const kickStreams = (key) => { for (const s of [...streams]) if (!s.gm && (key === null || s.key === key)) { send(s.res, 'gone', {}); try { s.res.end(); } catch (_) {} streams.delete(s); } };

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
      computeRanks();
    }
    const s = { res, gm, key: p ? nameKey(p.name) : null };
    streams.add(s);
    send(res, 'state', gm ? gmView() : playerView(p));
    if (p) { gmDirty = true; if (p.dropTimer) { clearTimeout(p.dropTimer); p.dropTimer = null; } }
    req.on('close', () => {
      streams.delete(s);
      if (!p) return;
      gmDirty = true;
      // hanya sebelum seri dimulai: peserta yang pergi dihapus agar namanya tidak tertahan
      p.dropTimer = setTimeout(() => {
        if (room.phase === 'lobby' && room.played.length === 0 && !isConnected(nameKey(p.name)) && room.players.get(nameKey(p.name)) === p) {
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
    if (room.phase !== 'lobby' || room.played.length > 0) return json(res, 403, { error: 'Permainan sudah berjalan. Tunggu sesi berikutnya.' });
    if (room.players.size >= CFG.MAX_PLAYERS) return json(res, 403, { error: 'Room penuh.' });
    const p = Object.assign({ name, token: crypto.randomBytes(16).toString('hex'), rounds: [], endsAt: 0, dropTimer: null }, freshStats());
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

  /* --- Game Master (butuh PIN) --- */
  if (route.startsWith('/api/gm/')) {
    if (!gmOk(req, url)) { await sleepMs(500); return json(res, 401, { error: 'PIN salah.' }); }
    const act = route.slice(8);
    const ok = () => json(res, 200, { ok: true });
    const bad = (m) => json(res, 400, { error: m });
    if (act === 'check') return ok();
    if (act === 'category') {
      if (room.phase !== 'lobby' || !WORDS[body.category]) return bad('Tidak valid.');
      if (room.played.includes(body.category)) return bad('Kategori ini sudah dimainkan.');
      room.category = body.category; pushGM(); return ok();
    }
    if (act === 'random') { // pilih kategori acak dari yang belum dimainkan
      if (room.phase !== 'lobby') return bad('Tidak valid.');
      let pool = Object.keys(WORDS).filter((k) => !room.played.includes(k));
      if (!pool.length) return bad('Semua kategori sudah dimainkan.');
      if (pool.length > 1 && room.category) pool = pool.filter((k) => k !== room.category);
      room.category = pool[crypto.randomInt(pool.length)];
      pushGM(); return json(res, 200, { ok: true, category: room.category });
    }
    if (act === 'rounds') {
      const n = Math.max(1, Math.min(Object.keys(WORDS).length, parseInt(body.n, 10) || 3));
      room.totalRounds = Math.max(n, room.played.length); pushAll(); return ok();
    }
    if (act === 'start') {
      if (room.phase !== 'lobby') return bad('Game sudah berjalan.');
      if (!room.category) return bad('Pilih kategori dulu.');
      if (room.played.includes(room.category)) return bad('Kategori ini sudah dimainkan.');
      if (room.players.size < 1) return bad('Belum ada peserta.');
      startGame(); return ok();
    }
    if (act === 'end') { if (room.phase === 'countdown') room.phase = 'playing'; endGame(); return ok(); }
    if (act === 'next') { // lanjut ke kategori berikutnya, skor akumulasi tetap
      if (room.phase !== 'finished') return bad('Belum ada hasil ronde.');
      clearTimeout(beginTimer);
      room.phase = 'lobby'; room.category = null; room.round++;
      room.totalRounds = Math.max(room.totalRounds, room.played.length + 1);
      for (const p of room.players.values()) Object.assign(p, freshStats());
      pushAll(); return ok();
    }
    if (act === 'series') { // tampilkan juara keseluruhan
      if (room.played.length === 0 || (room.phase !== 'finished' && room.phase !== 'lobby')) return bad('Belum ada ronde yang selesai.');
      room.phase = 'series'; room.round++;
      pushAll(); return ok();
    }
    if (act === 'reset') { // seri baru: peserta tetap, semua skor dikosongkan
      clearTimeout(beginTimer);
      room.phase = 'lobby'; room.category = null; room.round++; room.played = [];
      for (const p of room.players.values()) { Object.assign(p, freshStats()); p.rounds = []; }
      pushAll(); return ok();
    }
    if (act === 'clear') {
      clearTimeout(beginTimer); kickStreams(null);
      room.players.clear(); byToken.clear();
      room.phase = 'lobby'; room.category = null; room.round++; room.played = [];
      pushAll(); return ok();
    }
    if (act === 'kick') {
      const p = room.players.get(nameKey(normName(body.name)));
      if (!p) return json(res, 404, { error: 'Tidak ditemukan.' });
      kickStreams(nameKey(p.name));
      room.players.delete(nameKey(p.name)); byToken.delete(p.token);
      if (room.phase === 'playing' && room.players.size && [...room.players.values()].every((x) => x.finished)) endGame(); else pushAll();
      return ok();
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
