import { ROOTS, NOTES, split, none, plain, bassOf } from './chords.js';
import { LOW, basses } from './bass.js';
import { RISE, align, again } from './align.js';
import { loadPiano, strike, strikes, click } from './player.js';
import { pack, unpack } from './opus.js';
import { keys, chordWeights, rechart, regrid, keyFit } from './beats.js';

const $ = id => document.getElementById(id), FRAME = 2048 / 22050, KEY = 'chord-finder-v1';
const QUICK = ['', 'm', '7', 'maj7', 'm7', 'sus2', 'sus4', 'dim', 'aug'];

let labels = [], chart = [], tail = [], info = {}, now = 0, sel = -1, running = null, ready = false, started = false;
let rec = null;                 // what was heard, kept in memory only: { rate, parts, n } then { buffer, gain, spans }: spans are the stretches in use, in seconds
let grid = null, key = null;     // beats and bars; the home note and mode
let heard = null;               // the engine's raw result, for settling the chart again: { post, C, low, plain, rise }
let wave = [];                  // loudness peaks, 512 samples each
let session = 0, finding = false, version = 0;
let source = '';                // where the last sound came from
const TABS = 'CaptureController' in window && !!navigator.mediaDevices?.getDisplayMedia && !navigator.userAgentData?.mobile;   // a tab's sound can be shared
const INVITE = TABS ? 'Play a song in another tab, or nearby' : 'Play a song nearby and tap Listen';
let saved = null;               // the files this song is in: { name, sig }, sig being what they hold
let head = null;                // playback position in frames, or null while live

// ---- chords ----
function colour(l) {   // neighbours on the circle of fifths get neighbouring colours; minor chords are deeper
  const [r, q] = split(l); if (r < 0) return '#d9d3c7';
  const minor = /^(m(?!aj)|dim)/.test(q); return `oklch(${minor ? .72 : .85} ${minor ? .1 : .125} ${(r * 7 % 12) * 30 + 85})`;
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

// ---- worker ----
const worker = new Worker(new URL('worker.js', document.baseURI), { type: 'module' });
const bytes = {}; let waiting = null;
worker.onerror = e => fail('The chord engine could not start: ' + (e.message || 'unknown error'));
worker.onmessage = ({ data: m }) => {
  if (m.type === 'progress') { bytes[m.file] = m.bytes; if (!running) $('clock').textContent = `Loading ${(Object.values(bytes).reduce((a, b) => a + b, 0) / 1e6).toFixed(1)} MB`; }
  if (m.type === 'loaded') { beatWorker.postMessage({ type: 'load' }); ready = true; buttons(); if (!running) $('clock').textContent = 'Ready'; }
  if (m.type === 'started') { labels = m.labels; waiting?.(); waiting = null; }
  if (m.type === 'update') update(m);
  if (m.type === 'stopped' && !running) { settle(); finishRecording(); findBeat(m.post, m.low); }
  if (m.type === 'again') asked?.yes?.(m.heard);
  if (m.type === 'error') { if (asked?.no) asked.no(new Error(m.message)); else fail('The chord engine stopped: ' + m.message); }
};
worker.postMessage({ type: 'load', net: $('net').value });

const beatWorker = new Worker(new URL('beat-worker.js', document.baseURI), { type: 'module' });
beatWorker.onerror = () => { finding = false; facts(); };
beatWorker.onmessage = ({ data: m }) => {
  if (m.type === 'live' && running) { grid = m.grid; facts(); }
  if (m.type === 'left') { $('finding').textContent = `Finding the beat, ${Math.round(m.part * 100)}%`; }
  if (m.type === 'grid' && m.id === session && !running) { finding = false; grid = m.grid; if (heard) heard.rise = m.rise; settleChart(); }
  if (m.type === 'rise') gotAttacks(m.rise);
  if (m.type === 'error') { finding = false; facts(); fail('Beat detection stopped: ' + m.message); }
};

function update(u) {
  now = u.t;
  const all = u.path.map((c, i) => [u.from + i, labels[c]]);
  for (const [t, l] of all.filter(([t]) => t < u.done)) add(chart, t, l);
  tail = []; for (const [t, l] of all.filter(([t]) => t >= u.done)) add(tail, t, l);
  info = u; if (running) show(labels[u.live], u.conf); $('meter').firstElementChild.style.width = Math.max(0, Math.min(100, (20 * Math.log10(u.level + 1e-6) + 70) * 1.6)) + '%';
  render(); if (u.t % 20 === 0) { key = guessKey(); facts(); }
}
function add(list, t, l) { const s = list.at(-1); if (s && s.found === l && s.end === t) s.end = t + 1; else list.push({ start: t, end: t + 1, found: l, label: l }); }
function settle() { for (const s of tail) for (let t = s.start; t < s.end; t++) add(chart, t, s.found); tail = []; render(); save(); }

// ---- screen ----
function show(l, conf) {
  const c = $('chord'), quiet = info.level < 6e-4, unclear = l === '?' || (!none(l) && conf < .4);
  const text = none(l) || unclear ? (quiet ? 'Quiet' : unclear ? 'Unclear' : 'No chord') : l, [r, q] = split(l);
  c.textContent = text; c.className = (none(l) || unclear) ? 'idle' : (l.length > 4 ? 'long' : ''); c.classList.toggle('unsure', !none(l) && conf < .6);
  $('sub').textContent = none(l) || unclear ? (quiet ? running?.kind === 'tab' ? 'Play the song in the tab you shared' : 'Move the phone closer to the speaker' : '') : (NOTES[q] || []).map(i => ROOTS[(r + i) % 12]).join('  ');
  if (!unclear) $('stage').style.setProperty('--field', colour(l)); $('clock').textContent = clock((head ?? now) * FRAME);
}
const cv = $('line'), g = cv.getContext('2d'); let edgeOf = null;
function draw() {
  const W = cv.clientWidth, H = cv.clientHeight, d = devicePixelRatio || 1; if (cv.width !== Math.round(W * d) || cv.height !== Math.round(H * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); }
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H); if (!started) return;
  const span = 10 / FRAME, at = head === null ? now + 1 : head, hook = head === null ? W : W * .3, x = t => hook + (t - at) / span * W, ink = '#1d1a16', box = H - 48, mid = 20 + (box - 26) / 2, tall = (box - 30) / 2;
  edgeOf = px => at + (px - hook) / W * span;
  if (wave.length) {   // the sound itself
    const per = wave.rate * FRAME, top = Math.max(.002, wave.top), i0 = Math.max(0, Math.floor(edgeOf(0) * per)), i1 = Math.min(wave.length, Math.ceil(edgeOf(W) * per)); g.fillStyle = 'rgb(29 26 22 / .5)'; g.beginPath();
    for (let i = i0; i < i1; i++) { const h = Math.max(.7, Math.min(1, wave[i] / top) * tall); g.rect(x(i / per), mid - h, Math.max(1, W / span / per - .4), 2 * h); } g.fill();
  }
  if (part && head !== null) { g.fillStyle = 'rgb(29 26 22 / .14)'; g.fillRect(x(part.a), 0, x(part.b) - x(part.a), H); }   // the stretch marked in the chord panel
  if (grid) {   // beats and bars
    let bar = 0; g.fillStyle = ink; g.font = "700 13px 'Familjen Grotesk',sans-serif"; g.textBaseline = 'alphabetic';
    grid.beats.forEach((b, i) => { const one = !grid.phase[i], a = x(b / FRAME); if (one) bar++; if (a < -30 || a > W) return; g.globalAlpha = one ? 1 : .35; g.fillRect(a - (one ? 1 : .5), one ? 4 : 20, one ? 2 : 1, box - (one ? 6 : 24)); if (one && head !== null) g.fillText(bar, a + 5, 14); g.globalAlpha = 1; });
  }
  g.font = "700 20px 'Familjen Grotesk',sans-serif"; g.textBaseline = 'middle';
  for (const [list, sure] of [[chart, 1], [tail, 0]]) for (const s of list) {
    const a = x(s.start), b = x(s.end); if (b < 0 || a > W) continue;
    if (!none(s.label)) {
      g.fillStyle = sure ? ink : 'rgb(29 26 22 / .55)'; g.beginPath(); g.roundRect(a + 1, box, Math.max(2, b - a - 2), 40, 6); g.fill();
      const l = s.label, w = g.measureText(l).width; if (b - Math.max(a, 0) > w + 10) { g.fillStyle = '#fffdf8'; g.fillText(l, Math.max(a, 0) + 7, box + 21); }
    }
  }
  if (head !== null) { g.fillStyle = ink; g.fillRect(W * .3 - 2, 0, 4, H); }
}
let drag = null;   // slide the sound sideways to move through it
cv.onpointerdown = e => { if (running || !chart.length) return; drag = { x: e.clientX, t: place(), moved: false }; cv.setPointerCapture(e.pointerId); };
cv.onpointermove = e => { if (!drag) return; const d = e.clientX - drag.x; if (Math.abs(d) > 4) drag.moved = true; if (drag.moved) { if (playing) { pause(); drag.play = true; } moveTo(drag.t - d / cv.clientWidth * 10); } };
cv.onpointerup = e => { if (!drag) return; const o = drag; drag = null; if (!o.moved) seek(Math.max(0, Math.min(length(), edgeOf(e.clientX - cv.getBoundingClientRect().left) * FRAME))); else if (o.play) start(); };
cv.onpointercancel = () => drag = null;
const moveTo = t => { $('seek').value = t; position(); };
let rows = 0, drawing = false;
function render() {
  if (!drawing) { drawing = true; requestAnimationFrame(() => { drawing = false; draw(); }); }   // only one waits, as a page in the background draws nothing
  const box = $('chart'), has = chart.length > 0; $('empty').hidden = has; for (const b of ['copy', 'clear']) $(b).disabled = !has;
  $('player').hidden = !has || !!running || !!ed; bar(); $('stage').classList.toggle('rest', has && !running);
  const sig = version + '|' + !!running + '|' + chart.length + '|' + sel + '|' + chart.map(s => s.label).join(); if (sig === rows) return; rows = sig;
  const items = chart.map((s, i) => ({ s, i })).filter(({ s }) => !(none(s.label) && s.end - s.start < 5));
  box.replaceChildren(...items.map(({ s, i }) => {
    const e = document.createElement('button'), b = document.createElement('b'), m = document.createElement('small');
    b.textContent = none(s.label) ? '–' : s.label; const bar = grid && !running ? barAt(s.start * FRAME + .15) : 0; m.textContent = bar ? 'bar ' + bar : clock(s.start * FRAME); e.append(b, m); e.style.background = colour(s.label);
    e.className = (none(s.label) ? 'n ' : '') + (s.label !== s.found ? 'ed ' : '') + (i === sel ? 'on' : ''); e.dataset.i = i; e.onclick = () => { if (!running) seek(s.start * FRAME); pick(i); }; return e;
  }));
}
function pick(i, same) {   // same: keep the stretch that was marked
  if (ed) i = -1;   // chords are corrected outside the editor
  if (!same) { part = chart[i] ? { a: chart[i].start, b: chart[i].end } : null; $('tried').textContent = ''; }
  sel = i; const s = chart[i]; $('edit').hidden = !s; if (!s) return render();
  const [r, q] = split(s.label), n = bassOf(s.label); $('editing').textContent = `${none(s.label) ? 'No chord' : s.label} at ${clock(s.start * FRAME)}, ${((s.end - s.start) * FRAME).toFixed(1)} s long`;
  const btn = (t, on, f) => { const b = document.createElement('button'); b.textContent = t; b.setAttribute('aria-pressed', on); b.onclick = f; return b; };
  const set = l => { if (part.a === s.start && part.b === s.end) { keepEdits(); s.label = l; save(); pick(i, true); rechord(); } else paint([{ start: part.a, end: part.b, label: l }]); };
  $('roots').replaceChildren(...ROOTS.map((n, k) => btn(n, k === r, () => set(n + (r < 0 ? '' : q)))), btn('–', r < 0, () => set('N')));
  $('quals').replaceChildren(...QUICK.map(k => { const b = btn(k || 'major', r >= 0 && k === q, () => set(ROOTS[r] + k + (n < 0 ? '' : '/' + ROOTS[n]))); b.disabled = r < 0; return b; }));
  $('basses').replaceChildren(...(r < 0 ? [] : ROOTS.map((b, k) => btn('/' + b, k === (n < 0 ? r : n), () => set(ROOTS[r] + q + (k === r ? '' : '/' + b))))));
  $('merge').disabled = !i; $('revert').disabled = s.label === s.found; stretch(); render();
  $('edit').scrollIntoView({ block: 'nearest' });
}
$('close').onclick = () => pick(-1);
$('merge').onclick = () => { keepEdits(); chart[sel - 1].end = chart[sel].end; chart.splice(sel, 1); save(); pick(sel - 1); rechord(); };
$('revert').onclick = () => { keepEdits(); chart[sel].label = chart[sel].found; delete chart[sel].no; save(); pick(sel); rechord(); };

// ---- listening again ----
// The marked stretch is played to the engine a few more times, each time higher or lower, and the chords that turned out wrong are ruled out.
let part = null, asked = null;   // part: the marked stretch, { a, b } in frames; asked: waiting for the engine
const SHIFTS = [-2, -1, 1, 2], LONG = 60;   // semitones; seconds listened to at most
const steps = () => grid ? [0, ...grid.beats.map(b => b / FRAME), length() / FRAME] : null;   // where the ends of the stretch can go
function stretch() {
  if (!part) return; $('pfrom').textContent = exact(part.a * FRAME); $('pto').textContent = exact(part.b * FRAME); const long = (part.b - part.a) * FRAME > LONG;
  $('again2').disabled = !!asked || !!running || finding || !heard || long; $('again2').textContent = asked ? 'Listening' : 'Listen again'; $('hearpart').disabled = !!running;
  if (!heard && !finding) $('tried').textContent = 'Listening again needs the recording, which is not open.'; else if (long) $('tried').textContent = `Mark ${LONG} seconds or less to listen again.`; requestAnimationFrame(draw);
}
for (const b of document.querySelectorAll('#stretch .end button')) b.onclick = () => {
  const k = b.dataset.part, way = +b.dataset.by, at = part[k], all = steps(), E = length() / FRAME; let t = all ? (way > 0 ? all.find(x => x > at + .6) : all.findLast(x => x < at - .6)) ?? at : at + way * 2;
  t = Math.max(0, Math.min(E, t)); if (k === 'a' ? t < part.b - 1 : t > part.a + 1) { part[k] = t; $('tried').textContent = ''; pause(); moveTo(part.a * FRAME); stretch(); }
};
$('hearpart').onclick = () => { if (playing) return pause(); start(part.a * FRAME, part.b * FRAME); };
function paint(list, how) {   // new names for a stretch: list holds { start, end, label } without gaps
  keepEdits(); const A = list[0].start, B = list.at(-1).end, out = [], old = chart.filter(s => s.end > A && s.start < B);
  const mine = list.map(p => { const under = old.map(s => ({ s, d: Math.min(s.end, p.end) - Math.max(s.start, p.start) })).filter(x => x.d > 0).sort((x, y) => y.d - x.d), f = (under.find(x => x.s.found !== p.label) || under[0]).s; return { ...p, found: f.found }; });
  for (const s of chart) { if (s.start < A && s.end > A) out.push({ ...s, end: A }); else if (s.end <= A) out.push(s); }
  out.push(...mine); for (const s of chart) { if (s.end > B && s.start < B) out.push({ ...s, start: B }); else if (s.start >= B) out.push(s); }
  chart = out.filter(s => s.end - s.start > .5); for (let i = 1; i < chart.length; i++) chart[i].start = chart[i - 1].end;   // a sliver left over joins the chord after it
  version++; pick(chart.findIndex(s => s.end > A + .6), true); if (how) $('tried').textContent = how; save(); rechord();
}
$('again2').onclick = async () => {
  if (asked || !part) return; const { a, b } = part, id = session, from = Math.max(0, a * FRAME - 5), to = Math.min(length(), b * FRAME + 5); let more = [];
  if (rec?.buffer) {
    const rate = rec.buffer.sampleRate, c = new OfflineAudioContext(1, Math.ceil((to - from) * rate), rate); playSpans(c, rec.buffer, rec.spans, from, to, 0, c.destination); asked = true; stretch();
    try { const x = (await c.startRendering()).getChannelData(0); more = await new Promise((yes, no) => { asked = { yes, no }; worker.postMessage({ type: 'again', x, rate, shifts: SHIFTS, net: heard.C === 25 ? 'triads' : 'extended' }, [x.buffer]); }); }
    catch (e) { asked = null; stretch(); return fail('Could not listen again: ' + (e.message || e)); } asked = null;
  }
  if (id !== session || !heard || running || part?.a !== a || part?.b !== b) return stretch();   // another song or stretch by now
  const C = heard.C, T0 = Math.round(a), T1 = Math.max(T0 + 1, Math.min(Math.round(b), heard.post.length / C)), n = T1 - T0, E = new Float32Array(n * C), L = labels.map(split);
  for (let i = 0; i < n; i++) {   // what every listening agrees on, frame by frame
    const v = new Float64Array(C); let z = 0; for (let k = 0; k < C; k++) v[k] = Math.log(heard.post[(T0 + i) * C + k] + 1e-3);
    for (const { post, k: up } of more) { const t = Math.min(post.length / C - 1, Math.max(0, Math.round(((T0 + i) - from / FRAME) / 2 ** (up / 12)))); for (let k = 0; k < C; k++) v[k] += Math.log(post[t * C + k] + 1e-3); }
    const top = Math.max(...v); for (let k = 0; k < C; k++) z += v[k] = Math.exp((v[k] - top) / (more.length + 1)); for (let k = 0; k < C; k++) E[i * C + k] = v[k] / z;
  }
  const under = chart.filter(s => s.end > a + .5 && s.start < b - .5), wrong = s => new Set([plain(s.label), plain(s.found), ...(s.no || []), '?']), one = under.length === 1; let list;
  if (one) {   // one chord was wrong: the best other one for all of it
    const no = wrong(under[0]), score = labels.map((l, k) => { if (no.has(l)) return -1e9; let s = 0; for (let i = n > 4 ? 1 : 0; i < (n > 4 ? n - 1 : n); i++) s += Math.log(E[i * C + k] + 1e-4); return s / n + (key && L[k][0] >= 0 ? .3 * keyFit(L[k], key) : 0); });
    const best = score.indexOf(Math.max(...score)); if (score[best] < -1e8 || no.size > 9) { $('tried').textContent = 'Nothing else fits well. Pick the chord above.'; return stretch(); }
    list = [{ start: a, end: b, label: labels[best], no: [...no] }];
  } else {   // a stretch over several chords: new changes too, with each wrong chord ruled out where it stood
    for (const s of under) { const no = wrong(s); for (let k = 0; k < C; k++) if (no.has(labels[k])) for (let i = Math.max(0, Math.round(s.start) - T0); i < Math.min(n, Math.round(s.end) - T0); i++) E[i * C + k] = 0; }
    const g = grid && { beats: [], phase: [] }; if (g) grid.beats.forEach((t, i) => { if (t > (T0 - 2) * FRAME && t < (T1 + 2) * FRAME) { g.beats.push(t - T0 * FRAME); g.phase.push(grid.phase[i]); } });
    list = []; rechart(E, L, g, key).forEach((k, i) => { const p = list.at(-1); if (p?.label === labels[k]) p.end = T0 + i + 1; else list.push({ start: T0 + i, end: T0 + i + 1, label: labels[k] }); }); list[0].start = a; list.at(-1).end = b;
    if (grid) for (let i = 1; i < list.length; i++) { const t = list[i].start, near = grid.beats.reduce((p, q) => Math.abs(q / FRAME - t) < Math.abs(p / FRAME - t) ? q : p) / FRAME; if (Math.abs(near - t) < 1.1 && near > list[i - 1].start && near < list[i].end) list[i].start = list[i - 1].end = near; }
    for (const p of list) p.no = [...new Set(under.filter(s => s.end > p.start + 1 && s.start < p.end - 1).flatMap(s => [...wrong(s)]))];
  }
  list = list.flatMap(spelled); if (heard.rise) align(list, heard.rise, grid?.beats);
  const say = l => l.map(s => none(s.label) ? 'no chord' : s.label).join(', '); paint(list, `Now ${say(list)}. It was ${say(under)}.`);
};

// ---- sound in ----
const TAP = `registerProcessor('tap',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0}process(i){const c=i[0];if(c.length){for(let k=0;k<c[0].length;k++){let v=0;for(const h of c)v+=h[k];this.b[this.n++]=v/c.length;if(this.n===2048){this.port.postMessage(this.b);this.b=new Float32Array(2048);this.n=0}}}return true}})`;
function hear(x) { if (!running) return; keep(x); beatWorker.postMessage({ type: 'audio', x }); worker.postMessage({ type: 'audio', x }, [x.buffer]); }
async function tap(ctx, src) {
  let node;
  try {
    try { const u = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })); await ctx.audioWorklet.addModule(u); } catch { await ctx.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(TAP)); }
    node = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 1 }); node.port.onmessage = e => hear(e.data);
  } catch {
    node = ctx.createScriptProcessor(2048, 1, 1); node.onaudioprocess = e => hear(new Float32Array(e.inputBuffer.getChannelData(0)));
  }
  const mute = ctx.createGain(); mute.gain.value = 0; src.connect(node); node.connect(mute); mute.connect(ctx.destination); return node;
}
async function begin(ctx, src, extra = {}) {
  pause(); newSong(); head = null; rec = { rate: ctx.sampleRate, parts: [], n: 0 };
  session++; finding = false; grid = key = heard = null; wave = Object.assign([], { rate: ctx.sampleRate / 512, top: 0 }); beatWorker.postMessage({ type: 'start', sampleRate: ctx.sampleRate });
  chart = []; tail = []; now = 0; started = true; facts(); pick(-1); $('msg').hidden = true;
  await new Promise(r => { waiting = r; worker.postMessage({ type: 'start', net: $('net').value, stay: +$('stay').value, sampleRate: ctx.sampleRate }); });
  running = { ctx, src, ...extra }; source = extra.kind; running.node = await tap(ctx, src); buttons();
  stayAwake();
}
async function stayAwake() { try { const l = await navigator.wakeLock?.request('screen'); if (running) running.lock = l; else l?.release(); } catch { } }   // keep the screen on
document.addEventListener('visibilitychange', () => { if (running && !document.hidden) stayAwake(); });
async function stop(note) {
  const r = running; if (!r) return; running = null; finding = true; $('finding').textContent = 'Finding the beat'; r.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); try { r.src.stop?.(); } catch { } r.lock?.release?.(); await r.ctx.close().catch(() => { });
  worker.postMessage({ type: 'stop' }); $('chord').className = 'idle'; $('chord').textContent = note || 'Stopped'; $('sub').textContent = 'Play it back, or tap any chord below to correct it'; $('meter').firstElementChild.style.width = 0; buttons();
}
// ---- microphone ----
// Opening a Bluetooth microphone switches the headset or speaker to call quality, which ruins the music being played.
// Android's browser picks it by default, so the device's own microphone is chosen instead, unless another is picked in the options.
const WIRELESS = /bluetooth|buds|airpods|hands-?free|headset(?! earpiece)|headphone/i, OWN = /speakerphone|built-?in|internal|phone|microphone|array/i;
let micId = '';
const RAW = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };   // any of these also puts Android in call mode
const mics = async () => { try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.label); } catch { return []; } };
function ownMic(list) {
  const real = list.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications'); if (!real.some(d => WIRELESS.test(d.label))) return null;
  return real.find(d => /speakerphone|built-?in|internal/i.test(d.label)) || real.find(d => !WIRELESS.test(d.label) && OWN.test(d.label)) || real.find(d => !WIRELESS.test(d.label)) || null;
}
async function openMic() {
  const get = id => navigator.mediaDevices.getUserMedia({ audio: id ? { ...RAW, deviceId: { exact: id } } : RAW }), choose = async () => { const list = await mics(); return list.some(d => d.deviceId === micId) ? micId : ownMic(list)?.deviceId || ''; };
  const first = await choose(); let stream = await get(first).catch(e => { if (first && e.name !== 'NotAllowedError') return get(''); throw e; });
  const better = first ? '' : await choose();   // names are only known once the microphone has been allowed
  if (better && stream.getAudioTracks()[0].getSettings().deviceId !== better) { stream.getTracks().forEach(t => t.stop()); stream = await get(better).catch(() => get('')); }
  listMics(stream.getAudioTracks()[0].label); return stream;
}
async function listMics(used) {
  const list = await mics(); $('mic').replaceChildren(new Option('Automatic: avoids Bluetooth', ''), ...list.filter(d => d.deviceId !== 'default').map(d => new Option(d.label, d.deviceId))); $('mic').value = micId; if ($('mic').selectedIndex < 0) $('mic').value = '';
  if (used) $('used').textContent = 'Last used: ' + used;
}
// Listening makes no sound, so no speaker is opened for it where the browser allows that.
function quietContext() { try { return new AudioContext({ sinkId: { type: 'none' }, latencyHint: 'playback' }); } catch { return new AudioContext({ latencyHint: 'playback' }); } }
$('chord').textContent = INVITE; $('mic').onchange = e => { micId = e.target.value; save(); };

const fail = t => { $('msg').textContent = t; $('msg').hidden = false; $('msg').scrollIntoView({ block: 'center' }); };
async function listen(open, kind, ended, why) {
  pause(); let ctx;
  try {
    const stream = await open(); ctx = quietContext();
    await ctx.resume(); await begin(ctx, ctx.createMediaStreamSource(stream), { stream, kind });
    stream.getAudioTracks()[0].onended = ended;
  } catch (e) { ctx?.close(); const t = why(e); if (t) fail(t); }
}
$('listen').onclick = () => running ? stop() : listen(openMic, 'microphone',
  () => { stop('Microphone lost'); fail('Another app took the microphone, or it was disconnected. The chart up to that point is kept.'); },
  e => e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in your browser settings (tap the icon beside the address), then try again. Open file works without it.' : e.name === 'NotFoundError' ? 'No microphone was found on this device.' : 'Could not start listening: ' + e.message);

// ---- another tab's sound (Chrome, Edge and Opera on computers) ----
// The browser only shares a tab's sound together with its picture. The picture is dropped at once.
async function openTab() {
  const controller = new CaptureController(); controller.setFocusBehavior('focus-capturing-application');   // stay here, where the chords are
  const stream = await navigator.mediaDevices.getDisplayMedia({ controller, video: { displaySurface: 'browser', width: 16, height: 16, frameRate: 1 }, audio: RAW, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude', systemAudio: 'exclude' });
  if (!stream.getAudioTracks().length) { stream.getTracks().forEach(t => t.stop()); throw Object.assign(new Error(), { name: 'NoSound' }); }
  for (const t of stream.getVideoTracks()) { t.stop(); stream.removeTrack(t); } return stream;
}
$('tab').onclick = () => listen(openTab, 'tab', () => stop(),
  e => e.name === 'NotAllowedError' ? '' : e.name === 'NoSound' ? 'No sound was shared. Choose a browser tab, and leave the switch for its sound on.' : 'Could not listen to the tab: ' + e.message);
async function play(make, kind) {
  await stop(); const ctx = new AudioContext(); await ctx.resume();
  try {
    const src = ctx.createBufferSource(); src.buffer = await make(ctx); await begin(ctx, src, { kind }); src.connect(ctx.destination);
    src.onended = () => running?.src === src && setTimeout(() => stop('Finished'), 600); src.start();
  } catch (e) { ctx.close(); fail(kind === 'recording' ? 'This file could not be read as audio. Try an MP3, WAV or M4A file.' : 'The demo could not start: ' + e.message); }
}
$('open').onchange = async e => {
  const all = [...e.target.files]; e.target.value = ''; let song = null; for (const f of all) if (/\.crd$/i.test(f.name) || await f.slice(0, 18).text() === '{"format":"chorde"') song = f;
  if (song) { const sound = all.find(f => f !== song); return openSong(await song.text(), sound && await sound.arrayBuffer()); }
  if (alone && all[0]) return openSong(alone, await all[0].arrayBuffer());   // the sound that was asked for
  const f = all[0]; if (f) play(async ctx => ctx.decodeAudioData(await f.arrayBuffer()), 'recording');
};
$('demo').onclick = () => play(async ctx => {   // plucked strings: slow changes, then one chord a beat
  const sr = ctx.sampleRate, seq = [['C', 2], ['G', 2], ['Am', 2], ['F', 2], ['C', 1], ['G', 1], ['Am', 1], ['Em', 1], ['F', .6], ['C', .6], ['Dm', .6], ['G', .6], ['C', 3]], len = seq.reduce((a, s) => a + s[1], 0) + .5;
  const buf = ctx.createBuffer(1, Math.ceil(len * sr), sr), y = buf.getChannelData(0); let t = 0;
  for (const [l, d] of seq) {
    const [r, q] = split(l), third = q === 'm' ? 3 : 4;
    for (let beat = 0; beat < d; beat += 1) [[-12, .9], [0, .6], [third, .6], [7, .6], [12, .5]].forEach(([n, amp], k) => {
      const f = 130.81 * 2 ** ((r + n - (r > 7 ? 12 : 0)) / 12), P = Math.round(sr / f), ring = Float32Array.from({ length: P }, () => Math.random() * 2 - 1), o = Math.floor((t + beat + k * .012) * sr), end = Math.min(y.length, Math.floor((t + Math.min(d, beat + 1)) * sr));
      for (let i = 0; o + i < end; i++) { const j = i % P, v = ring[j]; y[o + i] += v * amp * .16 * Math.min(1, (end - o - i) / 400); ring[j] = .4985 * (v + ring[(j + 1) % P]); }
    });
    t += d;
  }
  return buf;
}, 'demo');
$('again').onclick = () => { pause(); guard(() => { fresh = true; bar(); }); }; $('back').onclick = () => { fresh = false; bar(); };
function buttons() {
  $('listen').disabled = !ready; $('listen').textContent = running ? 'Stop' : ready ? TABS ? 'Microphone' : 'Listen' : 'Loading';
  $('demo').disabled = $('open').disabled = !ready; $('net').disabled = $('mic').disabled = !!running; facts();
}
// With a song on screen, the bar is for playing it. The listening buttons would replace it, so they wait behind New recording.
let fresh = false;
function bar() {
  const has = chart.length > 0 && !running, choose = !running && (!has || fresh), show = (id, on) => { $(id).hidden = !on; }; $('bar').hidden = !!ed; keepRow(); $('songname').textContent = saved && has ? saved.name : 'Live chord finder';
  for (const id of ['play', 'editb', 'again']) show(id, has && !fresh); show('listen', running || choose); show('openl', choose);
  show('tab', choose && TABS && ready); show('demo', choose && !has); show('back', has && fresh); $('editb').disabled = !rec?.buffer || finding;
}
function newSong() { fresh = false; alone = null; $('choose').hidden = true; ed = parts = saved = null; keepEdits(); $('again2').disabled = false; $('editor').hidden = true; }

// ---- playback: the recording and the chart's chords, on one clock ----
const KEEP = 600;               // seconds of recording kept
const mix = { rec: 70, chords: 70, met: 70, recOn: true, chordsOn: true, metOn: false };
let out = null, playing = null;   // out: context and volume nodes; playing: { at, from, src, list, next, voices, timer }

function keep(x) {
  for (let i = 0; i < x.length; i += 512) { let v = 0; for (let k = i; k < i + 512 && k < x.length; k++) v = Math.max(v, Math.abs(x[k])); wave.push(v); wave.top = Math.max(wave.top * .9999, v); }
  if (!rec?.parts || rec.n >= KEEP * rec.rate) return;
  rec.parts.push(Int16Array.from(x, v => Math.max(-1, Math.min(1, v)) * 32767)); rec.n += x.length;
}
function finishRecording() {
  if (rec?.parts && rec.n) {
    const buffer = new AudioBuffer({ length: rec.n, sampleRate: rec.rate }), y = buffer.getChannelData(0); let o = 0, sum = 0;
    for (const p of rec.parts) for (let i = 0; i < p.length; i++) { const v = p[i] / 32767; y[o++] = v; sum += v * v; }
    rec = { buffer, spans: [[0, buffer.duration]], gain: Math.min(30, .1 / (Math.sqrt(sum / rec.n) + 1e-6)) };   // quiet microphones are brought up to a normal level
  }
  $('seek').max = length(); $('seek').value = 0; mixer(); position();
}
const length = () => Math.max(.1, rec?.spans ? rec.spans.reduce((t, [a, b]) => t + b - a, 0) : (chart.at(-1)?.end || 0) * FRAME);
function output() {
  if (out) return out; const ctx = new AudioContext(), limit = ctx.createDynamicsCompressor(), rg = ctx.createGain(), cg = ctx.createGain(), mg = ctx.createGain();
  limit.threshold.value = -8; limit.ratio.value = 12; limit.attack.value = .003; rg.connect(limit); cg.connect(limit); mg.connect(limit); limit.connect(ctx.destination);
  out = { ctx, rg, cg, mg, piano: null }; mixer(); return out;
}
const sounds = () => output().piano ||= loadPiano(out.ctx).catch(e => { out.piano = null; throw e; });
function mixer() {
  const has = !!rec?.buffer; $('recvol').value = mix.rec; $('chvol').value = mix.chords; $('metvol').value = mix.met; $('meton').setAttribute('aria-pressed', !!grid && mix.metOn); $('meton').disabled = $('metvol').disabled = !grid;
  $('recon').setAttribute('aria-pressed', has && mix.recOn); $('chon').setAttribute('aria-pressed', mix.chordsOn); $('recon').disabled = $('recvol').disabled = !has;
  $('norec').hidden = has || !chart.length; bar();
  if (!out) return; const level = (v, on) => on ? (v / 70) ** 2 : 0, t = out.ctx.currentTime;
  out.rg.gain.setTargetAtTime(level(mix.rec, mix.recOn) * (rec?.gain || 0), t, .02); out.cg.gain.setTargetAtTime(level(mix.chords, mix.chordsOn), t, .02); out.mg.gain.setTargetAtTime(level(mix.met, mix.metOn), t, .02);
}
function segments() {   // neighbours with the same name are one chord
  const o = []; for (const s of chart) { const p = o.at(-1); if (p && p.label === s.label) p.end = s.end * FRAME; else o.push({ t: s.start * FRAME, end: s.end * FRAME, label: s.label }); }
  return o.filter(s => !none(s.label));
}
const place = () => playing ? Math.max(playing.from, playing.from + out.ctx.currentTime - playing.at) : +$('seek').value;
async function start(from = +$('seek').value, until = length()) {
  if (running || playing) return; output(); $('play').disabled = true;
  try { await out.ctx.resume(); await sounds(); } catch (e) { return fail('The piano sounds could not be loaded: ' + e.message); } finally { $('play').disabled = false; }
  if (running || playing) return; if (from > length() - .2) from = 0;
  playing = { from, until, at: out.ctx.currentTime + .08, voices: [] };
  if (rec?.buffer) playing.src = playSpans(out.ctx, rec.buffer, rec.spans, from, until, playing.at, out.rg);
  $('play').textContent = $('hearit').textContent = $('hearpart').textContent = 'Pause'; $('msg').hidden = true; await rechord(); if (!playing) return; playing.timer = setInterval(schedule, 100); requestAnimationFrame(follow);
}
async function rechord() {   // after a start, or a correction: plan the chords again from here
  if (!playing) return; const p = playing; let samples;
  try { samples = await sounds(); } catch (e) { return fail('The piano sounds could not be loaded: ' + e.message); }
  if (playing !== p) return;
  p.voices.forEach(v => v.stop()); p.voices = []; const t = place();
  p.samples = samples; p.list = strikes(segments().map(s => ({ ...s, again: heard?.rise ? again(heard.rise, s.t, s.end, s.label, grid?.beats) : [] }))).filter(s => s.t + s.dur > t + .05).map(s => s.t < t ? { ...s, t, dur: s.t + s.dur - t } : s);
  p.clicks = grid ? grid.beats.map((b, i) => [b, !grid.phase[i]]).filter(([b]) => b > t) : []; schedule();
}
function schedule() {   // hands the next half second to the audio clock, which keeps exact time
  const p = playing; if (!p) return; const t = place();
  while (p.list.length && p.list[0].t < t + .5) {
    const s = p.list.shift(), when = Math.max(out.ctx.currentTime, p.at + s.t - p.from);
    p.voices.push({ end: s.t + s.dur + 1, stop: strike(out.ctx, out.cg, p.samples, s.label, when, s.dur) });
  }
  while (p.clicks.length && p.clicks[0][0] < t + .5) { const [b, one] = p.clicks.shift(); p.voices.push({ end: b + 1, stop: click(out.ctx, out.mg, Math.max(out.ctx.currentTime, p.at + b - p.from), one) }); }
  p.voices = p.voices.filter(v => v.end > t); if (t >= p.until) { pause(); $('seek').value = ed ? ed.a : p.until < length() - .01 ? p.from : 0; position(); }
}
function pause() {
  const p = playing; if (!p) return; const t = place(); playing = null; clearInterval(p.timer); p.voices.forEach(v => v.stop()); p.src?.stop();
  $('seek').value = t; $('play').textContent = $('hearit').textContent = 'Play'; $('hearpart').textContent = 'Play this part'; position();
}
function seek(t) { const was = !!playing; pause(); $('seek').value = t; position(); if (was) start(t); }
function position() {
  if (running) return; const t = place(); if (playing) $('seek').value = t;
  $('time').textContent = `${clock(t)} / ${clock(length())}`; $('seek').setAttribute('aria-valuetext', clock(t));
  if (!chart.length) return; head = t / FRAME; const i = chart.findIndex(s => s.start <= head && s.end > head);
  document.querySelector('#chart .play')?.classList.remove('play'); document.querySelector(`#chart [data-i="${i}"]`)?.classList.add('play');
  if (playing || t) { info = { level: 1 }; show(chart[i] ? chart[i].label : 'N', 1); }
  requestAnimationFrame(draw); drawEditor();
}
function follow() { if (!playing) return; position(); requestAnimationFrame(follow); }
$('play').onclick = () => playing ? pause() : start();
$('seek').oninput = e => seek(+e.target.value);
for (const [id, k] of [['recvol', 'rec'], ['chvol', 'chords'], ['metvol', 'met']]) $(id).oninput = e => { mix[k] = +e.target.value; mix[k + 'On'] = mix[k] > 0; mixer(); save(); };
for (const [id, k] of [['recon', 'rec'], ['chon', 'chords'], ['meton', 'met']]) $(id).onclick = () => { mix[k + 'On'] = !mix[k + 'On']; if (mix[k + 'On'] && !mix[k]) mix[k] = 70; mixer(); save(); };

// ---- editing the recording: trimming the ends, and sections ----
// Sections are blocks of whole bars on a timeline of bars. A section can slide to any free bars. What it leaves behind is silence, through which the beat runs on.
// Each edit only changes the list of blocks; compose() then builds the song from the one the editor was opened with (ed.base).
let ed = null, parts = null, kept = null;   // ed: the editor's state while open; parts: where the sections are, [from, to] in seconds, or null for one; kept: the song before the edits, for Undo
const over = $('over'), og = over.getContext('2d'), SHORTEST = 1, LEAD = .025, NEAR = .05, exact = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const barLines = () => grid ? grid.beats.filter((_, i) => !grid.phase[i]).map(b => Math.max(0, b - LEAD)) : [];   // just ahead of the beat, to keep the whole attack
const barTime = () => 60 / grid.bpm * grid.meter;
const snapshot = () => ({ rec, wave, chart: chart.map(s => ({ ...s })), now, grid, heard, parts });
function restore(s) { ({ rec, wave, now, grid, heard, parts } = s); chart = s.chart.map(c => ({ ...c })); }

// A stretch of sound is [from, to] in seconds; silence of d seconds is [-d, 0].
function takeSpans(spans, list) {   // the spans of a sound after its timeline is rearranged as arrange() does
  const o = [], put = (s, e) => { const p = o.at(-1); if (e - s < 1e-4) return; if (p && s < 0 && p[0] < 0) p[0] += s; else if (p && s >= 0 && p[0] >= 0 && Math.abs(p[1] - s) < .002) p[1] = e; else o.push([s, e]); };
  for (const part of list) {
    if (typeof part === 'number') { put(-part, 0); continue; } const [a, b] = part; let t = 0;
    for (const [s, e] of spans) { const x = Math.max(a, t), y = Math.min(b, t + e - s); if (y > x) if (s < 0) put(x - y, 0); else put(s + x - t, s + y - t); t += e - s; }
    if (b > t) put(Math.max(a, t) - b, 0);   // the sound ends before the song does
  }
  return o;
}
function arrange(list) {   // rebuilds the song from stretches of itself, [from, to] in seconds, and silences, as a number of seconds
  list = list.filter(p => typeof p === 'number' ? p > 1e-4 : p[1] - p[0] > 1e-4); const at = []; let L = 0; for (const p of list) { at.push(L); L += typeof p === 'number' ? p : p[1] - p[0]; }
  const each = (f, gap = () => []) => list.flatMap((p, i) => typeof p === 'number' ? gap(at[i], at[i] + p) : f(p[0], p[1], at[i] - p[0]));
  const source = t => { let i = at.length - 1; while (i && at[i] > t + 1e-6) i--; const p = list[i]; return typeof p === 'number' ? -1 : Math.min(p[1], t - at[i] + p[0]); };
  const pieces = l => {
    const o = [], all = each((a, b, d) => l.filter(s => s.end * FRAME > a && s.start * FRAME < b).map(s => ({ ...s, start: (Math.max(a, s.start * FRAME) + d) / FRAME, end: (Math.min(b, s.end * FRAME) + d) / FRAME })), (a, b) => [{ start: a / FRAME, end: b / FRAME, found: 'N', label: 'N' }]);
    for (const s of all) { const p = o.at(-1); if (s.end - s.start < .5) continue; if (p && p.label === s.label && p.found === s.found) p.end = s.end; else { if (p) s.start = p.end; o.push(s); } } return o;
  };
  const N = Math.ceil(L / FRAME), from = Array.from({ length: N }, (_, i) => { const t = source(i * FRAME); return t < 0 ? -1 : Math.round(t / FRAME); });
  const inner = from.map((k, i) => { if (k < 0) return k; const t = k * FRAME, p = list.find((p, j) => typeof p !== 'number' && i * FRAME >= at[j] - 1e-6 && i * FRAME < at[j] + p[1] - p[0]); return p && p[1] - p[0] > .4 ? Math.round(Math.max(p[0] && p[0] + .1, Math.min(p[1] - .1, t)) / FRAME) : k; });   // what was heard right at a cut still belongs to the chord beyond it
  const rows = (x, w, silent, from) => { const o = new x.constructor(N * w), last = x.length / w - 1; from.forEach((k, i) => { if (k >= 0) { k = Math.min(k, last); o.set(x.subarray(k * w, (k + 1) * w), i * w); } else if (silent >= 0) o[i * w + silent] = 1; }); return o; };
  chart = pieces(chart); if (heard) heard = { ...heard, post: rows(heard.post, heard.C, heard.C - 1, inner), low: heard.low && rows(heard.low, LOW, -1, inner), rise: heard.rise && rows(heard.rise, RISE, -1, inner), plain: pieces(heard.plain) };   // the last label is no chord
  now = N - 1;
  if (wave.rate) { const per = wave.rate, w = Array.from({ length: Math.round(L * per) }, (_, i) => { const t = source(i / per); return t < 0 ? 0 : wave[Math.round(t * per)] || 0; }); wave = Object.assign(w, { rate: per, top: wave.top }); }
  if (grid) {
    const b = each((a, b, d) => grid.beats.flatMap((t, i) => t >= a && t < b ? [[t + d, grid.phase[i], grid.strong[i]]] : [])), M = grid.meter, one = 60 / grid.bpm, extra = [];
    each(() => [], (u, v) => {   // the beat runs on through silence, evenly between the beats on either side
      const n = b.find(x => x[0] >= v - .001), p = b.findLast(x => x[0] < u + .001); if (!n) return []; const k = p ? Math.max(1, Math.round((n[0] - p[0]) / one)) : Math.floor(n[0] / one) + 1, gap = p ? (n[0] - p[0]) / k : one;
      for (let i = 1; i < k; i++) { const phase = ((n[1] - i) % M + M) % M; extra.push([n[0] - i * gap, phase, phase ? .05 : .95]); } return [];
    });
    b.push(...extra); b.sort((x, y) => x[0] - y[0]); grid = b.length < 4 ? null : { ...grid, beats: b.map(x => x[0]), phase: b.map(x => x[1]), strong: b.map(x => x[2]) };
  }
  rec = { ...rec, spans: takeSpans(rec.spans, list) }; $('seek').max = length();
}

// ---- blocks ----
// { from, to: seconds in ed.base; pos, bars: place and length on the timeline; lead: bars up to its first bar line, when it starts between two;
//   pre, post: silence that fills its first and last bar; at: where it starts in the song, in seconds }
function toBlocks(list) {
  const B = barLines(), one = barTime(), L = length(), up = x => Math.max(1, Math.ceil((x - NEAR) / one)), lead0 = B[0] > NEAR ? up(B[0]) : 0, near = t => B.findIndex(b => Math.abs(b - t) < NEAR); let free = 0;
  return (list || [[0, L]]).map(([x, y]) => {
    let i = near(x), lead = 0, pre = 0, post = 0, end = near(y); if (i < 0) { i = B.findIndex(b => b > x); if (i < 0) i = B.length - 1; lead = up(B[i] - x); pre = Math.max(0, lead * one - B[i] + x); }
    if (end < 0) { const j = Math.max(0, B.findLastIndex(b => b < y)), t = up(y - B[j]); post = Math.max(0, t * one - y + B[j]); end = j + t; }
    const pos = Math.max(free, i + lead0 - lead), bars = Math.max(1, end + lead0 - pos); free = pos + bars; return { from: x, to: y, pos, bars, lead, pre, post, at: x };
  });
}
function compose() {
  restore(ed.base); const list = [], one = ed.blocks.length > 1 || ed.moved ? barTime() : 0; let bar = 0, t = 0, owed = 0; ed.blocks.sort((x, y) => x.pos - y.pos);
  for (const b of ed.blocks) { const quiet = b.pos === 0 ? 0 : owed + (b.pos - bar) * one + b.pre; if (quiet > 1e-4) list.push(quiet); b.at = t += quiet; list.push([b.from, b.to]); t += b.to - b.from; bar = b.pos + b.bars; owed = b.post; }
  if (ed.moved) arrange(list); version++;
}
const isFree = (b, pos) => pos >= 0 && ed.blocks.every(o => o === b || pos + b.bars <= o.pos || pos >= o.pos + o.bars);
const lastBar = () => Math.max(...ed.blocks.map(b => b.pos + b.bars));
function nextFree(b, way) { for (let p = b.pos + way; p >= 0 && p <= lastBar() + 4; p += way) if (isFree(b, p)) return p; return -1; }
function edit(f) {   // one edit, which Undo takes back
  pause(); const was = { blocks: ed.blocks.map(b => ({ ...b })), a: ed.a, b: ed.b, sel: ed.sel, moved: ed.moved, at: +$('seek').value }, atEnd = ed.b > length() - NEAR; ed.undo.push(was); const mark = f(); compose();
  const L = length(); if (atEnd) ed.b = L; ed.b = Math.max(Math.min(SHORTEST, L), Math.min(L, ed.b)); ed.a = Math.max(0, Math.min(ed.a, ed.b - SHORTEST)); $('seek').value = Math.max(0, Math.min(L, mark ?? ed.blocks[ed.sel]?.at ?? was.at)); showEditor();
}
function slide(b, pos) { edit(() => { b.pos = pos; ed.moved = true; ed.blocks.sort((x, y) => x.pos - y.pos); ed.sel = ed.blocks.indexOf(b); }); }
const blockAt = t => ed.blocks.findIndex(b => t >= b.at - .001 && t < b.at + b.to - b.from);
function splitAt() {   // the bar line nearest the marker, if the section there can be split at it
  if (!ed.bars) return null; const t = place(), b = ed.blocks[blockAt(t)]; if (!b) return null; const end = b.at + b.to - b.from, l = barLines().filter(x => x > b.at + NEAR && x < end - NEAR); if (!l.length) return null;
  const far = l.filter(x => x - b.at > 30 / grid.bpm && end - x > 30 / grid.bpm); if (!far.length) return null; const x = far.reduce((p, q) => Math.abs(q - t) < Math.abs(p - t) ? q : p); return { b, x, off: l.indexOf(x) + 1 + (b.lead ? b.lead - 1 : 0) };
}
$('split').onclick = () => { const s = splitAt(); if (!s) return; edit(() => { const { b, x, off } = s, cut = b.from + x - b.at; ed.blocks.splice(ed.blocks.indexOf(b), 1, { ...b, to: cut, bars: off, post: 0 }, { ...b, from: cut, pos: b.pos + off, bars: b.bars - off, lead: 0, pre: 0 }); ed.sel = ed.blocks.findIndex(o => o.from === cut); return x; }); };
$('drop').onclick = () => edit(() => { const [b] = ed.blocks.splice(ed.sel, 1); ed.moved = true; ed.sel = Math.min(ed.sel, ed.blocks.length - 1); return b.at; });
$('sooner').onclick = () => { const b = ed.blocks[ed.sel]; slide(b, nextFree(b, -1)); };
$('later').onclick = () => { const b = ed.blocks[ed.sel]; slide(b, nextFree(b, 1)); };
$('back1').onclick = () => { const s = ed.undo.pop(); if (!s) return; pause(); Object.assign(ed, { blocks: s.blocks, a: s.a, b: s.b, sel: s.sel, moved: s.moved }); compose(); $('seek').max = length(); $('seek').value = s.at; showEditor(); };

// ---- the editor on screen ----
function closeEditor() { ed = null; version++; $('editor').hidden = true; $('seek').max = length(); $('seek').value = 0; head = 0; save(); facts(); render(); position(); $('undone').hidden = !kept; }
$('editb').onclick = () => {
  pause(); pick(-1); const bars = barLines().length > 2; ed = { a: 0, b: length(), base: snapshot(), bars, moved: false, sel: 0, undo: [], blocks: bars ? toBlocks(parts) : [{ from: 0, to: length(), pos: 0, bars: 1, lead: 0, pre: 0, post: 0, at: 0 }] };
  $('undone').hidden = true; showEditor(); $('editor').scrollIntoView({ block: 'nearest' });
};
$('cancel').onclick = () => { pause(); restore(ed.base); closeEditor(); };
$('done').onclick = () => {
  const { a, b, blocks, base, moved } = ed; pause(); const L0 = base.rec.spans.reduce((t, [s, e]) => t + e - s, 0), cut = a > NEAR || b < length() - NEAR; if (cut) arrange([[a, b]]);
  parts = blocks.length > 1 || blocks[0].at > NEAR ? blocks.map(o => [Math.max(a, o.at) - a, Math.min(b, o.at + o.to - o.from) - a]).filter(([x, y]) => y - x > NEAR) : null; if (!parts?.length) parts = null;
  if (moved || cut) { kept = base; $('undot').textContent = Math.abs(L0 - length()) < 1 ? 'Edited' : `Edited: ${clock(length())} long, was ${clock(L0)}`; } closeEditor();
};
$('unedit').onclick = () => { pause(); restore(kept); kept = null; closeEditor(); };
function keepEdits() { kept = null; $('undone').hidden = true; }   // a later correction would be lost by going back
function ends() { $('froms').textContent = exact(ed.a); $('tos').textContent = exact(ed.b); $('done').disabled = !ed.undo.length && ed.a < NEAR && ed.b > length() - NEAR; }
function showEditor() {
  $('editor').hidden = false; facts(); render(); position(); ends(); const many = ed.blocks.length > 1 || ed.moved, b = ed.blocks[ed.sel]; $('back1').disabled = !ed.undo.length; $('split').hidden = !ed.bars; $('nosplit').hidden = ed.bars; $('section').hidden = !many || !b; if (!b) return;
  $('which').textContent = `Section ${ed.sel + 1} of ${ed.blocks.length}: ${b.bars} bar${b.bars > 1 ? 's' : ''}, ${exact(b.to - b.from)}`; $('sooner').disabled = nextFree(b, -1) < 0; $('later').disabled = nextFree(b, 1) < 0; $('drop').disabled = ed.blocks.length < 2;
}
const span = () => length() + (ed.blocks.length > 1 || ed.moved ? 4 * barTime() : 0);   // with sections, room to slide past the end
let shape = {};   // the wave, one height per pixel
function drawEditor() {
  if (!ed) return; const W = over.clientWidth, H = over.clientHeight, d = devicePixelRatio || 1, L = length(), V = span(), css = getComputedStyle(document.body), ink = css.color, paper = css.backgroundColor; if (!W) return;
  if (over.width !== Math.round(W * d) || over.height !== Math.round(H * d)) { over.width = Math.round(W * d); over.height = Math.round(H * d); }
  if (shape.version !== version || shape.W !== W) { const at = q => Math.floor(q / (W - 24) * V * (wave.rate || 0)), h = []; for (let i = 0; i < W - 24; i++) { let v = 0; for (let k = at(i); k < Math.max(at(i) + 1, at(i + 1)); k++) v = Math.max(v, wave[k] || 0); h.push(v / Math.max(.002, wave.top || 0)); } shape = { version, W, h }; }
  og.setTransform(d, 0, 0, d, 0, 0); og.clearRect(0, 0, W, H); const x = t => 12 + t / V * (W - 24), box = H - 20, mid = 14 + (box - 18) / 2, tall = (box - 22) / 2, many = ed.blocks.length > 1 || ed.moved; og.fillStyle = ink;
  if (many) ed.blocks.forEach((b, i) => { og.globalAlpha = i === ed.sel ? .24 : .08; og.beginPath(); og.roundRect(x(b.at) + 1, 12, Math.max(2, x(b.at + b.to - b.from) - x(b.at) - 2), box - 14, 5); og.fill(); });
  const l = barLines(); og.globalAlpha = .3; if (many && l.length && (W - 24) / (V / barTime()) > 5) for (const t of l) og.fillRect(x(t) - .5, 12, 1, box - 14);
  og.globalAlpha = .6; shape.h.forEach((v, i) => { const h = Math.min(1, v) * tall; if (h > .3) og.fillRect(12 + i, mid - h, 1, 2 * h); }); og.fillRect(12, mid - .5, x(L) - 12, 1); og.globalAlpha = 1;
  for (const s of chart) if (!none(s.label)) { og.fillStyle = colour(s.label); og.fillRect(x(s.start * FRAME), box, Math.max(1, x(Math.min(L, s.end * FRAME)) - x(s.start * FRAME) - .5), 16); }
  og.fillStyle = paper; og.globalAlpha = .8; og.fillRect(0, 0, x(ed.a), H); og.fillRect(x(ed.b), 0, W - x(ed.b), H); og.globalAlpha = 1;
  og.fillStyle = ink; const p = x(place()); og.fillRect(p - 1, 6, 2, H - 6); og.beginPath(); og.moveTo(p - 6, 0); og.lineTo(p + 6, 0); og.lineTo(p, 9); og.fill();
  for (const t of [ed.a, ed.b]) { og.fillRect(x(t) - 1.5, 10, 3, H - 10); og.beginPath(); og.arc(x(t), mid, 9, 0, 7); og.fill(); }
  const n = barAt(place() + .03), c = splitAt(); $('spot').textContent = exact(place()) + (n ? ', bar ' + n : ''); $('split').disabled = !c; $('split').textContent = c ? `Split at bar ${barAt(c.x + LEAD + .001)}` : 'Split';
  if (held?.pos >= 0) { const b = ed.blocks[ed.sel], a = b.at + (held.pos - b.pos) * barTime(); og.strokeStyle = ink; og.lineWidth = 3; og.beginPath(); og.roundRect(x(a) + 1, 11, Math.max(4, x(a + b.to - b.from) - x(a) - 2), box - 11, 5); og.stroke(); const m = held.pos - b.pos; $('spot').textContent = m ? `${Math.abs(m)} bar${Math.abs(m) > 1 ? 's' : ''} ${m > 0 ? 'later' : 'earlier'}` : 'Back in place'; }
}
function setEnd(k, t) {   // the big picture above follows the end being moved
  if (playing) pause(); const L = length(); if (L <= SHORTEST) return; ed[k] = k === 'a' ? Math.max(0, Math.min(ed.b - SHORTEST, t)) : Math.min(L, Math.max(ed.a + SHORTEST, t)); ends(); moveTo(ed[k]);
}
let held = null; const spotOf = e => { const r = over.getBoundingClientRect(); return (e.clientX - r.left - 12) / (r.width - 24) * span(); }, within = t => Math.max(0, Math.min(length(), t));
over.onpointerdown = e => {   // near an end: drag it; on a section: slide it; elsewhere: move the marker
  if (!ed) return; const t = spotOf(e), px = s => Math.abs(s - t) / span() * (over.clientWidth - 24), k = px(ed.a) <= px(ed.b) ? 'a' : 'b'; over.setPointerCapture(e.pointerId); pause();
  if (px(ed[k]) < 22) held = { end: k, off: ed[k] - t }; else { const i = blockAt(t), many = ed.blocks.length > 1 || ed.moved; held = { x: e.clientX, t, block: many ? i : -1 }; if (many && i >= 0) ed.sel = i; $('seek').value = within(t); showEditor(); }
};
over.onpointermove = e => {
  if (!held || !ed) return; const t = spotOf(e); if (held.end) return setEnd(held.end, t + held.off); if (held.block < 0) return moveTo(within(t)); if (!held.on && Math.abs(e.clientX - held.x) < 8) return; held.on = true;
  const b = ed.blocks[ed.sel], want = Math.max(0, Math.min(lastBar() + 4, b.pos + Math.round((t - held.t) / barTime()))); held.pos = b.pos; for (let k = 0; k <= lastBar() + 4; k++) { const p = [want - k, want + k].find(q => isFree(b, q)); if (p !== undefined) { held.pos = p; break; } } drawEditor();
};
over.onpointerup = () => { const h = held; held = null; if (!ed || !h) return; if (h.pos >= 0 && h.pos !== ed.blocks[ed.sel].pos) slide(ed.blocks[ed.sel], h.pos); else drawEditor(); };
over.onpointercancel = () => { held = null; drawEditor(); };
for (const b of document.querySelectorAll('#editor .end button')) b.onclick = () => setEnd(b.dataset.end, ed[b.dataset.end] + +b.dataset.by);
$('hearit').onclick = () => { if (playing) return pause(); const t = place(); start(t < ed.a || t > ed.b - .2 ? ed.a : t, ed.b); };

// Plays the stretches of a sound one after the other, silences included, with a very short crossfade where two meet. from and until are song times; returns { stop }.
function playSpans(ctx, buffer, spans, from, until, when, out) {
  const FADE = .006, on = []; let t = 0;
  spans.forEach(([s, e], i) => {
    const a = Math.max(from, t), b = Math.min(until, t + e - s), at = when + a - from, more = i < spans.length - 1 && b === t + e - s; if (b > a && s >= 0) {
      const src = ctx.createBufferSource(), g = ctx.createGain(); src.buffer = buffer; src.connect(g).connect(out); src.start(at, s + a - t, b - a + (more ? FADE : 0)); on.push(src);
      if (i && a === t) { g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(1, at + FADE); } if (more) { g.gain.setValueAtTime(1, Math.max(at + FADE, at + b - a)); g.gain.linearRampToValueAtTime(0, Math.max(at + FADE, at + b - a) + FADE); }
    } t += e - s;
  });
  return { stop: () => on.forEach(s => { try { s.stop(); } catch { } }) };
}

// ---- beat, bars and key ----
const METER = { 2: '2/4', 3: '3/4', 4: '4/4', 5: '5/4', 6: '6/8', 7: '7/8' };
function guessKey() {   // from how long each chord lasts, as shown in the chart
  const w = new Float64Array(24), t = chart.map(s => ({ s, r: split(s.label) })).filter(({ r }) => r[0] >= 0), id = ([r, q]) => r * 2 + (/^(m(?!aj)|dim)/.test(q) ? 1 : 0);
  for (const { s, r } of t) w[id(r)] += (s.end - s.start) * FRAME; const k = keys(w, t.length ? [id(t[0].r), id(t.at(-1).r)] : [])[0]; return k || null;
}
const keyName = k => `${ROOTS[k.tonic]} ${k.mode}`, barAt = t => { let n = 0; if (grid) for (let i = 0; i < grid.beats.length && grid.beats[i] <= t; i++) n += !grid.phase[i]; return n; };
function facts() {
  const f = [grid && `${Math.round(grid.bpm)} BPM`, grid && METER[grid.meter], key && keyName(key)].filter(Boolean);
  $('facts').textContent = f.length ? f.join('   ') : running ? 'Tempo and key appear after about 10 seconds' : '';
  $('music').hidden = !!running || !chart.length || !!ed; $('finding').hidden = !finding; $('nobeat').hidden = finding || !!grid; $('tempo').textContent = grid ? `${Math.round(grid.bpm)} BPM` : 'No beat';
  for (const id of ['half', 'double', 'signature', 'shift']) $(id).disabled = !grid; if (grid) $('signature').value = grid.meter; if (key) { $('tonic').value = key.tonic; $('mode').value = key.mode; }
  mixer();
}
function findBeat(post, low) {
  const C = labels.length, id = session; heard = post?.length ? { post, C, low, plain: chart.map(s => ({ ...s })) } : null; key = guessKey(); finding = !!heard; $('finding').textContent = 'Finding the beat'; facts();
  if (heard) beatWorker.postMessage({ type: 'finish', id, post, C });
}
// Draw up the chart again from what the engine heard, with beat and key as clues. Corrections made by hand stay.
function settleChart(newKey = true) {
  if (heard) {
    const L = labels.map(split), fixed = chart.filter(s => s.label !== s.found); let next = heard.plain.map(s => ({ ...s, label: s.found }));
    if (newKey) { const e = heard.plain.map(s => split(s.found)).filter(r => r[0] >= 0).map(([r, q]) => r * 2 + (/^(m(?!aj)|dim)/.test(q) ? 1 : 0)); key = keys(chordWeights(heard.post, L), [e[0], e.at(-1)])[0] || null; }
    if ($('clues').value === 'on') { next = []; rechart(heard.post, L, grid, key).forEach((c, t) => add(next, t, labels[c])); if (grid) snap(next); }
    next = next.flatMap(spelled); if (heard.rise) align(next, heard.rise, $('clues').value === 'on' && grid ? grid.beats : []);
    for (const f of fixed) next = next.flatMap(s => { let a = Math.max(s.start, f.start), b = Math.min(s.end, f.end); if (b > a) { if (a - s.start < 2) a = s.start; if (s.end - b < 2) b = s.end; } return b <= a ? [s] : [{ ...s, end: a }, { start: a, end: b, found: s.found, label: f.label, no: f.no }, { ...s, start: b }].filter(p => p.end - p.start > .01); });
    chart = []; for (const s of next) { const p = chart.at(-1); if (p && p.label === s.label && p.end === s.start) p.end = s.end; else chart.push(s); }
  }
  version++; pick(-1); save(); facts(); position(); rechord();
}
// The chord with the bass note heard under it, C/E, where that is clear. A held chord is split where its bass moves.
function spelled(s) {
  if (!heard?.low || $('slashes').value !== 'on') return [s];
  return basses(heard.low, s.start, s.end, s.label, grid ? grid.beats.map(b => b / FRAME) : []).map(({ start, end, bass }) => { const label = bass < 0 ? s.label : `${s.label}/${ROOTS[bass]}`; return { ...s, start, end, found: label, label }; });
}
function snap(list) {   // chord changes heard within a tenth of a second of a beat are moved onto it
  for (let i = 1; i < list.length; i++) { const t = list[i].start, b = grid.beats.reduce((p, q) => Math.abs(q / FRAME - t) < Math.abs(p / FRAME - t) ? q : p) / FRAME; if (Math.abs(b - t) < 1.1 && b > list[i - 1].start && b < list[i].end) list[i].start = list[i - 1].end = b; }
}
const beatEdit = how => { keepEdits(); grid = regrid(grid, how); settleChart(false); };
$('half').onclick = () => beatEdit('half'); $('double').onclick = () => beatEdit('double'); $('shift').onclick = () => beatEdit('shift'); $('signature').onchange = e => beatEdit(+e.target.value);
$('tonic').replaceChildren(...ROOTS.map((n, i) => new Option(n, i))); $('tonic').onchange = $('mode').onchange = () => { keepEdits(); const mode = $('mode').value; key = { tonic: +$('tonic').value, mode, minor: ['minor', 'dorian', 'phrygian'].includes(mode) }; settleChart(false); };
$('clues').onchange = $('slashes').onchange = () => { keepEdits(); settleChart(false); };

// ---- options, saving, export ----
$('stay').onchange = e => { worker.postMessage({ type: 'stay', stay: +e.target.value }); save(); };
$('net').onchange = e => { ready = false; buttons(); worker.postMessage({ type: 'load', net: e.target.value }); save(); };
function save() { try { localStorage.setItem(KEY, JSON.stringify({ stay: $('stay').value, net: $('net').value, mic: micId, chart, now, mix, key, clues: $('clues').value, slashes: $('slashes').value, grid: grid && { ...grid, beats: grid.beats.map(b => +b.toFixed(3)), strong: grid.strong.map(b => +b.toFixed(2)) } })); } catch { } }
// ---- songs saved as files ----
// name.crda is the recording as it was heard, compressed: an ordinary Ogg Opus file. name.crd is JSON with the chords, beats, key and edits, and what the engine heard, so that work can go on from there.
const BAD = /[\\/:*?"<>|\u0000-\u001f]/g, today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `Song ${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}.${z(d.getMinutes())}`; };
const state = () => JSON.stringify([chart, grid, key, parts, rec?.spans]), unsaved = () => !!rec?.buffer && !running && saved?.sig !== state();
let naming = null, alone = null;   // naming: the recording that the name in the box is for
function keepRow() {
  const has = !!rec?.buffer && !running && !ed; $('keep').hidden = !has; if (!has) return; if (naming !== rec.buffer) { naming = rec.buffer; $('title').value = saved?.name || today(); }
  const same = saved && $('title').value.trim() === saved.name, open = unsaved(); $('savesong').disabled = finding || !!busySaving || (same && !open); $('savesong').textContent = same && open ? 'Save changes' : 'Save';
  $('savedt').textContent = busySaving || (finding ? 'It can be saved once the beat is found.' : !saved ? 'Not saved yet.' : open ? 'The latest changes are not saved.' : 'Saved to your downloads as two files, .crd and .crda. To go on later, choose both with Open file.');
}
$('title').oninput = keepRow; let busySaving = '';
const squeeze = post => { let s = ''; for (let i = 0; i < post.length; i++) s += String.fromCharCode(Math.round(Math.sqrt(Math.max(0, Math.min(1, post[i]))) * 255)); return btoa(s); };   // a byte for each probability
const bytes64 = x => { let s = ''; for (const v of x) s += String.fromCharCode(v); return btoa(s); };
const spread = t => Float32Array.from(atob(t), c => (c.charCodeAt(0) / 255) ** 2);
function crd(name) {
  return JSON.stringify({ format: 'chorde', version: 2, sound: name + '.crda', saved: new Date().toISOString(), source, seconds: rec.buffer.duration, gain: rec.gain, frame: FRAME, spans: rec.spans, parts, chart, now, grid, key,
    heard: heard && { labels, plain: heard.plain, post: squeeze(heard.post), low: heard.low && bytes64(heard.low), aligned: !!heard.rise } });
}
async function saveSong(want) {   // true once both files are safe
  if (!rec?.buffer || busySaving || finding) return false; pause(); let name = want.replace(BAD, ' ').replace(/ +/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 80) || today(); const old = saved?.name === name; const { buffer } = rec, id = session, sig = state();
  try {
    busySaving = 'Saving'; keepRow(); const text = crd(name), packed = rec.packed ||= await pack(buffer);   // a song that was opened keeps its sound as it is
    if (!old) { download(new Blob([packed]), name + '.crda'); await new Promise(r => setTimeout(r, 400)); } download(new Blob([text]), name + '.crd');
    if (id === session) { saved = { name, sig }; $('title').value = name; } return true;
  } catch (e) { fail('The song could not be saved: ' + e.message); return false; } finally { busySaving = ''; bar(); save(); }
}
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
$('savesong').onclick = () => saveSong($('title').value);
function guard(then) {   // before a song goes: offer to save it
  if (!unsaved()) return then(); $('askname').value = $('title').value; $('yes').disabled = finding; $('ask').showModal();
  $('yes').onclick = async () => { $('ask').close(); if (await saveSong($('askname').value)) then(); }; $('no').onclick = () => { $('ask').close(); then(); };
}
$('stay2').onclick = () => $('ask').close();
$('choose').onclick = () => $('open').click();
// The starts of notes are not kept in the file. They are found again from the sound, as it is arranged now.
let sought = null;   // the arrangement that was sent off, and whether the chords still have to be moved to them
function seekAttacks(move) {
  if (!heard || !rec?.buffer) return; const rate = rec.buffer.sampleRate, y = rec.buffer.getChannelData(0), x = new Float32Array(Math.ceil(length() * rate)); let t = 0;
  for (const [s, e] of rec.spans) { if (s >= 0) x.set(y.subarray(Math.round(s * rate), Math.min(Math.round(e * rate), Math.round(s * rate) + x.length - Math.round(t * rate))), Math.round(t * rate)); t += e - s; }
  sought = { spans: rec.spans, move }; beatWorker.postMessage({ type: 'rise', x, sampleRate: rate }, [x.buffer]);
}
function gotAttacks(rise) {
  const s = sought; sought = null; if (!s || running || !heard || heard.rise) return; if (rec?.spans !== s.spans) return seekAttacks(s.move);
  heard.rise = rise; if (s.move) { const kept = saved?.sig === state(); align(chart, rise, grid?.beats); if (kept) saved.sig = state(); version++; save(); render(); }   // saved before chords were moved to their attack
  rechord();
}
async function openSong(text, sound) {
  let o, buffer, packed;
  try {
    if (text.startsWith('OggS')) throw new Error('this file holds only its sound. Open the .crd file with the same name'); try { o = JSON.parse(text); } catch { throw new Error('it is not a Chorde file, or it is damaged'); } if (o.version === 1) throw new Error('it was saved by version 0.4, and newer versions use other files'); if (o.format !== 'chorde' || !(o.version >= 1) || !Array.isArray(o.chart) || !Array.isArray(o.spans)) throw new Error('it is not a Chorde file'); if (o.version > 2) throw new Error('it was made by a newer version of the app');
    if (!o.chart.length || !o.chart.every(s => s.end > s.start && typeof s.label === 'string' && typeof s.found === 'string')) throw new Error('its chords are damaged');
    if (!sound) { fail(`The sound for this song is in ${o.sound}. Choose that file too.`); alone = text; $('choose').hidden = false; return; }
    packed = new Uint8Array(sound); buffer = await unpack(sound.slice(0)); if (Math.abs(buffer.duration - o.seconds) > .5) throw new Error(`the sound chosen belongs to another song. This one needs ${o.sound}`);
  } catch (e) { return fail('This song could not be opened: ' + e.message); }
  if (running) return; pause(); newSong(); session++; finding = false; $('msg').hidden = true;
  const per = buffer.sampleRate / 512, raw = buffer.getChannelData(0), at = o.spans.filter(([s, e]) => s < 0 || s < buffer.duration).map(([s, e]) => [s, s < 0 ? 0 : Math.min(e, buffer.duration)]);
  const peaks = new Float32Array(Math.ceil(raw.length / 512)); for (let i = 0; i < raw.length; i++) { const v = Math.abs(raw[i]), k = i >> 9; if (v > peaks[k]) peaks[k] = v; }
  wave = at.flatMap(([s, e]) => Array.from({ length: Math.round((e - s) * per) }, (_, i) => s < 0 ? 0 : peaks[Math.round(s * per) + i] || 0)); wave.rate = per; wave.top = peaks.reduce((a, b) => Math.max(a, b), 0);
  rec = { buffer, packed, spans: at, gain: o.gain || 1 }; chart = o.chart; now = o.now || Math.ceil(o.chart.at(-1).end); grid = o.grid || null; key = o.key || null; parts = o.parts || null; source = o.source || 'saved song'; tail = []; started = true; head = 0;
  heard = null; if (o.heard) { labels = o.heard.labels; heard = { post: spread(o.heard.post), C: labels.length, low: o.heard.low && Uint8Array.from(atob(o.heard.low), c => c.charCodeAt(0)), plain: o.heard.plain }; }
  saved = { name: (o.sound || 'Song').replace(/\.crda$/i, ''), sig: state() }; version++; $('seek').max = length(); $('seek').value = 0; pick(-1); save(); buttons(); render(); position(); show('N', 1); $('chord').textContent = 'Ready to play'; $('sub').textContent = 'Tap Play, or tap any chord below to correct it'; $('stage').scrollIntoView(); seekAttacks(!o.heard?.aligned);
}
async function copy(b, text) { const was = b.textContent; try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Copy blocked'; } setTimeout(() => b.textContent = was, 1500); }
function barChart() {   // four bars to a line; % means the chord from the bar before goes on
  const n = barAt(1e9), at = Array.from({ length: n + 1 }, () => []); let last = '';
  for (const s of chart) { const b = barAt(s.start * FRAME + .15), l = none(s.label) ? '-' : s.label; if (l !== last || !at[b].length) at[b].push(l); last = l; }
  const lines = []; for (let b = 1; b <= n; b += 4) lines.push('| ' + at.slice(b, b + 4).map(x => x.join(' ') || '%').join(' | ') + ' |');
  return [$('facts').textContent, at[0].some(l => l !== '-') ? 'Before bar 1: ' + at[0].filter(l => l !== '-').join(' ') : '', ...lines].filter(Boolean).join('\n');
}
$('copy').onclick = e => copy(e.target, grid ? barChart() : chart.filter(s => !none(s.label)).map(s => `${clock(s.start * FRAME)}  ${s.label}`).join('\n'));
$('clear').onclick = () => guard(clearAll);
function clearAll() { pause(); newSong(); session++; finding = false; rec = grid = key = heard = null; wave = []; head = null; $('chord').className = 'idle'; $('chord').textContent = INVITE; $('sub').textContent = ''; tail = []; chart = []; sel = -1; $('edit').hidden = true; save(); render(); facts(); }
try {
  const o = JSON.parse(localStorage.getItem(KEY)); if (o) { $('stay').value = o.stay; if (o.net !== $('net').value) { $('net').value = o.net; $('net').onchange({ target: $('net') }); } micId = o.mic || ''; chart = o.chart || []; now = o.now || 0; Object.assign(mix, o.mix); grid = o.grid || null; if (chart.length) head = 0; key = o.key || null; $('clues').value = o.clues || 'on'; $('slashes').value = o.slashes || 'on'; started = chart.length > 0; }
} catch { }
facts(); buttons(); render(); $('seek').max = length(); listMics(); new ResizeObserver(draw).observe(cv); new ResizeObserver(drawEditor).observe(over);
