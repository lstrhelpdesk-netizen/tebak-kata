/* Util bersama: suara, API, jam server, SSE */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let clockOffset = 0;
const serverNow = () => Date.now() + clockOffset;
const syncClock = (now) => { clockOffset = now - Date.now(); };

async function api(path, body, headers) {
  const r = await fetch(path, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: JSON.stringify(body || {}) });
  let data = {};
  try { data = await r.json(); } catch (_) {}
  if (!r.ok) { const e = new Error(data.error || 'Terjadi kesalahan'); e.status = r.status; throw e; }
  return data;
}

function connectEvents(url, { onState, onGone, onOnline, onOffline, onClosed }) {
  const es = new EventSource(url);
  es.addEventListener('state', (e) => { onOnline && onOnline(); onState(JSON.parse(e.data)); });
  es.addEventListener('gone', () => { es.close(); onGone && onGone(); });
  es.onerror = () => { if (es.readyState === 2 && onClosed) { onClosed(); } else { onOffline && onOffline(); } };
  return es;
}

/* Audio */
let audioCtx, muted = false, musicTimer, noteIdx = 0;
const melody = [130.81, 164.81, 196.0, 246.94];
function initAudio() { if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) {} } if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); }
function tone(type, f1, f2, dur, vol) {
  if (muted || !audioCtx) return;
  const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime;
  o.connect(g); g.connect(audioCtx.destination); o.type = type;
  o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.7);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.start(t); o.stop(t + dur);
}
const sndOk = () => tone('sine', 600, 1200, 0.2, 0.3);
const sndBad = () => tone('sawtooth', 400, 100, 0.4, 0.2);
const sndTick = () => tone('square', 660, 660, 0.15, 0.12);
const sndGo = () => tone('square', 880, 1320, 0.4, 0.15);
function musicOn() { musicOff(); if (muted || !audioCtx) return; noteIdx = 0; musicTimer = setInterval(() => { tone('triangle', melody[noteIdx], melody[noteIdx], 0.3, 0.05); noteIdx = (noteIdx + 1) % melody.length; }, 400); }
function musicOff() { clearInterval(musicTimer); }
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, initAudio));

function confetti(el) {
  el.innerHTML = '';
  const em = ['✨', '🎉', '🎊', '🎈', '⭐', '🏆', '🎀', '🎁'];
  for (let i = 0; i < 30; i++) {
    const d = document.createElement('div'); d.className = 'cf';
    d.textContent = em[Math.floor(Math.random() * em.length)];
    d.style.left = Math.random() * 100 + '%';
    d.style.animationDuration = Math.random() * 2 + 3 + 's';
    d.style.animationDelay = Math.random() * 4 + 's';
    el.appendChild(d);
  }
}

/* Keep-alive: mencegah server gratisan tertidur saat lobby */
setInterval(() => { fetch('/ping', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);
