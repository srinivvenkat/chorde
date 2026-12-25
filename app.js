import { ROOTS, NOTES, split, none } from './chords.js';
import { loadInstrument, strike, strikes, sound, click } from './player.js';
import { keys, chordWeights, rechart, regrid } from './beats.js';
import { inversion } from './stems.js';

const $ = id => document.getElementById(id), FRAME = 2048 / 22050, KEY = 'chord-finder-v1';
const QUICK = ['', 'm', '7', 'maj7', 'm7', 'sus2', 'sus4', 'dim', 'aug'];

let labels = [], chart = [], tail = [], marks = [], log = [], info = {}, now = 0, sel = -1, running = null, ready = false, ms = [], started = false;
let rec = null;                 // what was heard, kept in memory only: { rate, parts, n } then { buffer }
let grid = null, key = null;     // beats and bars; the home note and mode
let heard = null;               // the engine's raw result, for settling the chart again: { post, C, plain }
let lines = null;               // { melody, bass }: notes [{ t, end, midi }]; bassH: seconds per pitch class; sound: { melody, bass } as audio
let stemWorker = null;          // at work on the lines
let wave = [];                  // loudness peaks, 512 samples each
let session = 0, finding = false, version = 0;
let head = null;                // playback position in frames, or null while live

// ---- chords ----
function colour(l) {   // neighbours on the circle of fifths get neighbouring colours; minor chords are deeper
  const [r, q] = split(l); if (r < 0) return '#d9d3c7';
  const minor = /^(m(?!aj)|dim)/.test(q); return `oklch(${minor ? .72 : .85} ${minor ? .1 : .125} ${(r * 7 % 12) * 30 + 85})`;
}
const name = s => s.label + (s.bass >= 0 ? '/' + ROOTS[s.bass] : '');   // C/E: a C chord with E as the lowest note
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
  if (m.type === 'stopped' && !running) { settle(); finishRecording(); findBeat(m.post); }
  if (m.type === 'error') fail('The chord engine stopped: ' + m.message);
};
worker.postMessage({ type: 'load', net: $('net').value });

const beatWorker = new Worker(new URL('beat-worker.js', document.baseURI), { type: 'module' });
beatWorker.onerror = () => { finding = false; facts(); };
beatWorker.onmessage = ({ data: m }) => {
  if (m.type === 'live' && running) { grid = m.grid; facts(); }
  if (m.type === 'left') { $('finding').textContent = `Finding the beat, ${Math.round(m.part * 100)}%`; }
  if (m.type === 'grid' && m.id === session && !running) { finding = false; grid = m.grid; settleChart(); }
  if (m.type === 'error') { finding = false; facts(); fail('Beat detection stopped: ' + m.message); }
};

function update(u) {
  now = u.t; ms.push(u.ms); if (ms.length > 100) ms.shift();
  log[u.t] = u.top.map(([c, p]) => [labels[c], +p.toFixed(2)]);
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
  $('sub').textContent = none(l) || unclear ? (quiet ? 'Move the phone closer to the speaker' : '') : (NOTES[q] || []).map(i => ROOTS[(r + i) % 12]).join('  ');
  if (!unclear) $('stage').style.setProperty('--field', colour(l)); $('clock').textContent = clock((head ?? now) * FRAME);
}
const HIGH = 76, LOW = 58, lane = k => head !== null && mix.adv && mix[k + 'On'] && lines?.[k].length > 0;   // heights of the note lanes
const cv = $('line'), g = cv.getContext('2d'); let edgeOf = null;
function draw() {
  const W = cv.clientWidth, H = cv.clientHeight, d = devicePixelRatio || 1; if (cv.width !== Math.round(W * d) || cv.height !== Math.round(H * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); }
  g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H); if (!started) return;
  const span = 10 / FRAME, at = head === null ? now + 1 : head, hook = head === null ? W : W * .3, x = t => hook + (t - at) / span * W, ink = '#1d1a16', box = H - 48 - (lane('bass') ? LOW : 0), under = box - (lane('melody') ? HIGH : 0), mid = 20 + (under - 26) / 2, tall = (under - 30) / 2;
  edgeOf = px => at + (px - hook) / W * span;
  if (wave.length) {   // the sound itself
    const per = wave.rate * FRAME, top = Math.max(.002, wave.top), i0 = Math.max(0, Math.floor(edgeOf(0) * per)), i1 = Math.min(wave.length, Math.ceil(edgeOf(W) * per)); g.fillStyle = 'rgb(29 26 22 / .5)'; g.beginPath();
    for (let i = i0; i < i1; i++) { const h = Math.max(.7, Math.min(1, wave[i] / top) * tall); g.rect(x(i / per), mid - h, Math.max(1, W / span / per - .4), 2 * h); } g.fill();
  }
  if (grid) {   // beats and bars
    let bar = 0; g.fillStyle = ink; g.font = "700 13px 'Familjen Grotesk',sans-serif"; g.textBaseline = 'alphabetic';
    grid.beats.forEach((b, i) => { const one = !grid.phase[i], a = x(b / FRAME); if (one) bar++; if (a < -30 || a > W) return; g.globalAlpha = one ? 1 : .35; g.fillRect(a - (one ? 1 : .5), one ? 4 : 20, one ? 2 : 1, under - (one ? 6 : 24)); if (one && head !== null) g.fillText(bar, a + 5, 14); g.globalAlpha = 1; });
  }
  g.font = "700 20px 'Familjen Grotesk',sans-serif"; g.textBaseline = 'middle';
  for (const [list, sure] of [[chart, 1], [tail, 0]]) for (const s of list) {
    const a = x(s.start), b = x(s.end); if (b < 0 || a > W) continue;
    if (!none(s.label)) {
      g.fillStyle = sure ? ink : 'rgb(29 26 22 / .55)'; g.beginPath(); g.roundRect(a + 1, box, Math.max(2, b - a - 2), 40, 6); g.fill();
      const l = name(s), w = g.measureText(l).width; if (b - Math.max(a, 0) > w + 10) { g.fillStyle = '#fffdf8'; g.fillText(l, Math.max(a, 0) + 7, box + 21); }
    }
  }
  g.font = "700 12px 'Familjen Grotesk',sans-serif";   // melody above the chords, bass below
  for (const [k, top, high] of [['melody', under + 2, HIGH - 8], ['bass', box + 46, LOW - 4]]) if (lane(k)) {
    const all = lines[k].map(n => n.midi), lo = Math.min(...all), hi = Math.max(lo + 1, ...all);
    for (const n of lines[k]) {
      const a = x(n.t / FRAME), b = x(n.end / FRAME); if (b < 0 || a > W) continue; const y = top + (hi - n.midi) / (hi - lo) * (high - 15), t = ROOTS[n.midi % 12];
      g.fillStyle = 'rgb(29 26 22 / .8)'; g.beginPath(); g.roundRect(a + .5, y, Math.max(3, b - a - 1), 15, 4); g.fill(); if (b - a > g.measureText(t).width + 6) { g.fillStyle = '#fffdf8'; g.fillText(t, a + 4, y + 8.5); }
    }
  }
  if (head !== null) { g.fillStyle = ink; g.fillRect(W * .3 - 2, 0, 4, H); }
  g.fillStyle = ink; for (const m of marks) { const a = x(m); if (a > 0) { g.beginPath(); g.moveTo(a - 7, box - 14); g.lineTo(a + 7, box - 14); g.lineTo(a, box - 2); g.fill(); } }
}
let drag = null;   // slide the sound sideways to move through it
cv.onpointerdown = e => { if (running || !chart.length) return; drag = { x: e.clientX, t: place(), moved: false }; cv.setPointerCapture(e.pointerId); };
cv.onpointermove = e => { if (!drag) return; const d = e.clientX - drag.x; if (Math.abs(d) > 4) drag.moved = true; if (drag.moved) { if (playing) { pause(); drag.play = true; } moveTo(drag.t - d / cv.clientWidth * 10); } };
cv.onpointerup = e => { if (!drag) return; const o = drag; drag = null; if (!o.moved) seek(Math.max(0, Math.min(length(), edgeOf(e.clientX - cv.getBoundingClientRect().left) * FRAME))); else if (o.play) start(); };
cv.onpointercancel = () => drag = null;
const moveTo = t => { $('seek').value = t; position(); };
let rows = 0;
function render() {
  requestAnimationFrame(draw);
  const box = $('chart'), has = chart.length > 0; $('empty').hidden = has; for (const b of ['copy', 'report', 'clear']) $(b).disabled = !has; $('csv').disabled = !has;
  $('player').hidden = !has || !!running; $('stage').classList.toggle('rest', has && !running);
  const sig = version + '|' + !!running + '|' + chart.length + '|' + marks.length + '|' + sel + '|' + chart.map(name).join(); if (sig === rows) return; rows = sig;
  const items = chart.map((s, i) => ({ t: s.start, s, i })).filter(({ s }) => !(none(s.label) && s.end - s.start < 5)).concat(marks.map(t => ({ t }))).sort((a, b) => a.t - b.t);
  box.replaceChildren(...items.map(({ s, i }) => {
    if (!s) { const e = document.createElement('span'); e.className = 'miss'; e.textContent = 'missed'; return e; }
    const e = document.createElement('button'), b = document.createElement('b'), m = document.createElement('small');
    b.textContent = none(s.label) ? '–' : name(s); const bar = grid && !running ? barAt(s.start * FRAME + .15) : 0; m.textContent = bar ? 'bar ' + bar : clock(s.start * FRAME); e.append(b, m); e.style.background = colour(s.label);
    e.className = (none(s.label) ? 'n ' : '') + (s.label !== s.found ? 'ed ' : '') + (i === sel ? 'on' : ''); e.dataset.i = i; e.onclick = () => { if (!running) seek(s.start * FRAME); pick(i); }; return e;
  }));
}
function pick(i) {
  sel = i; const s = chart[i]; $('edit').hidden = !s; if (!s) return render();
  const [r, q] = split(s.label); $('editing').textContent = `${none(s.label) ? 'No chord' : name(s)} at ${clock(s.start * FRAME)}, ${((s.end - s.start) * FRAME).toFixed(1)} s long`;
  const btn = (t, on, f) => { const b = document.createElement('button'); b.textContent = t; b.setAttribute('aria-pressed', on); b.onclick = f; return b; };
  const set = l => { s.label = l; basses(); save(); pick(i); rechord(); };
  $('roots').replaceChildren(...ROOTS.map((n, k) => btn(n, k === r, () => set(n + (r < 0 ? '' : q)))), btn('–', r < 0, () => set('N')));
  $('quals').replaceChildren(...QUICK.map(k => { const b = btn(k || 'major', r >= 0 && k === q, () => set(ROOTS[r] + k)); b.disabled = r < 0; return b; }));
  $('merge').disabled = !i; $('revert').disabled = s.label === s.found; render();
  $('edit').scrollIntoView({ block: 'nearest' });
}
$('close').onclick = () => pick(-1);
$('merge').onclick = () => { chart[sel - 1].end = chart[sel].end; chart.splice(sel, 1); basses(); save(); pick(sel - 1); rechord(); };
$('revert').onclick = () => { chart[sel].label = chart[sel].found; basses(); save(); pick(sel); rechord(); };

// ---- sound in ----
const TAP = `registerProcessor('tap',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0}process(i){const c=i[0];if(c.length){for(let k=0;k<c[0].length;k++){let v=0;for(const h of c)v+=h[k];this.b[this.n++]=v/c.length;if(this.n===2048){this.port.postMessage(this.b);this.b=new Float32Array(2048);this.n=0}}}return true}})`;
async function tap(ctx, src) {
  const send = x => { if (!running) return; keep(x); beatWorker.postMessage({ type: 'audio', x }); worker.postMessage({ type: 'audio', x }, [x.buffer]); }; let node;
  try {
    try { const u = URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })); await ctx.audioWorklet.addModule(u); } catch { await ctx.audioWorklet.addModule('data:text/javascript,' + encodeURIComponent(TAP)); }
    node = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 1 }); node.port.onmessage = e => send(e.data);
  } catch {
    node = ctx.createScriptProcessor(2048, 1, 1); node.onaudioprocess = e => send(new Float32Array(e.inputBuffer.getChannelData(0)));
  }
  const mute = ctx.createGain(); mute.gain.value = 0; src.connect(node); node.connect(mute); mute.connect(ctx.destination); return node;
}
async function begin(ctx, src, extra = {}) {
  pause(); dropLines(); head = null; rec = { rate: ctx.sampleRate, parts: [], n: 0 };
  session++; finding = false; grid = key = heard = null; wave = Object.assign([], { rate: ctx.sampleRate / 512, top: 0 }); beatWorker.postMessage({ type: 'start', sampleRate: ctx.sampleRate });
  chart = []; tail = []; marks = []; log = []; now = 0; ms = []; started = true; facts(); pick(-1); $('msg').hidden = true;
  await new Promise(r => { waiting = r; worker.postMessage({ type: 'start', net: $('net').value, stay: +$('stay').value, sampleRate: ctx.sampleRate }); });
  running = { ctx, src, ...extra }; running.node = await tap(ctx, src); buttons();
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
$('mic').onchange = e => { micId = e.target.value; save(); };

const fail = t => { $('msg').textContent = t; $('msg').hidden = false; $('msg').scrollIntoView({ block: 'center' }); };
$('listen').onclick = async () => {
  if (running) return stop();
  pause(); let ctx;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'NotAllowedError' });
    const stream = await openMic(); ctx = quietContext();
    await ctx.resume(); await begin(ctx, ctx.createMediaStreamSource(stream), { stream, kind: 'microphone' });
    stream.getAudioTracks()[0].onended = () => { stop('Microphone lost'); fail('Another app took the microphone, or it was disconnected. The chart up to that point is kept.'); };
  } catch (e) {
    ctx?.close(); fail(e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in your browser settings (tap the icon beside the address), then tap Listen again. Open recording and Try demo work without it.' : e.name === 'NotFoundError' ? 'No microphone was found on this device.' : 'Could not start listening: ' + e.message);
  }
};
async function play(make, kind) {
  await stop(); const ctx = new AudioContext(); await ctx.resume();
  try {
    const src = ctx.createBufferSource(); src.buffer = await make(ctx); await begin(ctx, src, { kind }); src.connect(ctx.destination);
    src.onended = () => running?.src === src && setTimeout(() => stop('Finished'), 600); src.start();
  } catch (e) { ctx.close(); fail(kind === 'recording' ? 'This file could not be read as audio. Try an MP3, WAV or M4A file.' : 'The demo could not start: ' + e.message); }
}
$('open').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) play(async ctx => ctx.decodeAudioData(await f.arrayBuffer()), 'recording'); };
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
$('missed').onclick = () => { marks.push(now); render(); };
function buttons() {
  facts(); $('listen').disabled = !ready; $('listen').textContent = running ? 'Stop' : ready ? 'Listen' : 'Loading'; $('missed').hidden = !running; $('openl').hidden = $('demo').hidden = !!running; $('demo').disabled = $('open').disabled = !ready; $('net').disabled = $('mic').disabled = !!running;
}

// ---- playback: the recording and the chart's chords, on one clock ----
const KEEP = 600;               // seconds of recording kept
const mix = { rec: 70, chords: 70, met: 70, recOn: true, chordsOn: true, metOn: false, instrument: 'piano', melody: 70, bass: 70, melodyOn: true, bassOn: true, lineNotes: false, adv: false };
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
    rec = { buffer, gain: Math.min(30, .1 / (Math.sqrt(sum / rec.n) + 1e-6)) };   // quiet microphones are brought up to a normal level
  }
  $('seek').max = length(); $('seek').value = 0; mixer(); position();
}
const length = () => Math.max(.1, rec?.buffer?.duration || 0, (chart.at(-1)?.end || 0) * FRAME);
function output() {
  if (out) return out; const ctx = new AudioContext(), limit = ctx.createDynamicsCompressor(), rg = ctx.createGain(), cg = ctx.createGain(), mg = ctx.createGain(), melody = ctx.createGain(), bass = ctx.createGain();
  limit.threshold.value = -8; limit.ratio.value = 12; limit.attack.value = .003; rg.connect(limit); cg.connect(limit); mg.connect(limit); melody.connect(limit); bass.connect(limit); limit.connect(ctx.destination);
  out = { ctx, rg, cg, mg, melody, bass, sounds: {} }; mixer(); return out;
}
const sounds = name => output().sounds[name] ||= loadInstrument(out.ctx, name).catch(e => { delete out.sounds[name]; throw e; });
function mixer() {
  const has = !!rec?.buffer; $('recvol').value = mix.rec; $('chvol').value = mix.chords; $('metvol').value = mix.met; $('meton').setAttribute('aria-pressed', !!grid && mix.metOn); $('meton').disabled = $('metvol').disabled = !grid;
  $('recon').setAttribute('aria-pressed', has && mix.recOn); $('chon').setAttribute('aria-pressed', mix.chordsOn); $('recon').disabled = $('recvol').disabled = !has;
  $('norec').hidden = has || !chart.length;
  for (const b of $('insts').children) b.setAttribute('aria-pressed', b.dataset.v === mix.instrument);
  const recorded = !!lines?.sound, notes = mix.lineNotes || !recorded; $('lines').hidden = !lines; $('find').hidden = !has || !!lines || !!stemWorker; $('findb').disabled = finding || !heard;
  for (const k of ['melody', 'bass']) { const none = !lines?.[k].length; $(k + 'on').disabled = $(k + 'vol').disabled = none; $(k + 'on').setAttribute('aria-pressed', !none && mix[k + 'On']); $(k + 'vol').value = mix[k]; }
  $('asrec').disabled = !recorded; $('asrec').setAttribute('aria-pressed', !notes); $('asnotes').setAttribute('aria-pressed', notes);
  cv.style.height = 150 + (lane('melody') ? HIGH : 0) + (lane('bass') ? LOW : 0) + 'px';
  if (!out) return; const level = (v, on) => on ? (v / 70) ** 2 : 0, t = out.ctx.currentTime;
  out.rg.gain.setTargetAtTime(level(mix.rec, mix.recOn) * (rec?.gain || 0), t, .02); for (const k of ['melody', 'bass']) out[k].gain.setTargetAtTime(level(mix[k], mix.adv && mix[k + 'On']) * (notes ? .8 : .85 * (k === 'bass' ? lines.boost : 1)), t, .02); out.cg.gain.setTargetAtTime(level(mix.chords, mix.chordsOn), t, .02); out.mg.gain.setTargetAtTime(level(mix.met, mix.metOn), t, .02);
}
function segments() {   // neighbours with the same name are one chord
  const o = []; for (const s of chart) { const p = o.at(-1); if (p && p.label === name(s)) p.end = s.end * FRAME; else o.push({ t: s.start * FRAME, end: s.end * FRAME, label: name(s) }); }
  return o.filter(s => !none(s.label));
}
const place = () => playing ? Math.max(playing.from, playing.from + out.ctx.currentTime - playing.at) : +$('seek').value;
async function start(from = +$('seek').value) {
  if (running || playing) return; output(); $('play').disabled = true;
  try { await out.ctx.resume(); await sounds(mix.instrument); } catch (e) { return fail('The instrument sounds could not be loaded: ' + e.message); } finally { $('play').disabled = false; }
  if (running || playing) return; if (from > length() - .2) from = 0;
  playing = { from, at: out.ctx.currentTime + .08, voices: [] };
  if (rec?.buffer && from < rec.buffer.duration) { const src = playing.src = out.ctx.createBufferSource(); src.buffer = rec.buffer; src.connect(out.rg); src.start(playing.at, from); }
  lineSounds();
  $('play').textContent = 'Pause'; $('msg').hidden = true; await rechord(); if (!playing) return; playing.timer = setInterval(schedule, 100); requestAnimationFrame(follow);
}
async function rechord() {   // after a start, a correction or a change of instrument: plan the chords again from here
  if (!playing) return; const p = playing, name = mix.instrument; let samples;
  try { samples = await sounds(name); } catch (e) { return fail('The instrument sounds could not be loaded: ' + e.message); }
  const wanted = lines && (mix.lineNotes || !lines.sound); let low = null; if (wanted && lines.bass.length) try { low = await sounds('bass'); } catch (e) { return fail('The bass sound could not be loaded: ' + e.message); }
  if (playing !== p || name !== mix.instrument) return;
  p.voices.forEach(v => v.stop()); p.voices = []; const t = place();
  p.samples = samples; p.low = low; p.name = name; p.list = strikes(segments(), name).filter(s => s.t + s.dur > t + .05).map(s => s.t < t ? { ...s, t, dur: s.t + s.dur - t } : s);
  p.clicks = grid ? grid.beats.map((b, i) => [b, !grid.phase[i]]).filter(([b]) => b > t) : [];
  p.notes = wanted && lines ? (low ? ['melody', 'bass'] : ['melody']).flatMap(k => lines[k].filter(n => n.end > t + .05).map(n => ({ k, midi: n.midi, t: Math.max(t, n.t), dur: n.end - Math.max(t, n.t) }))).sort((a, b) => a.t - b.t) : []; schedule();
}
function schedule() {   // hands the next half second to the audio clock, which keeps exact time
  const p = playing; if (!p) return; const t = place();
  while (p.list.length && p.list[0].t < t + .5) {
    const s = p.list.shift(), when = Math.max(out.ctx.currentTime, p.at + s.t - p.from);
    p.voices.push({ end: s.t + s.dur + 1, stop: strike(out.ctx, out.cg, p.samples, p.name, s.label, when, s.dur) });
  }
  while (p.clicks.length && p.clicks[0][0] < t + .5) { const [b, one] = p.clicks.shift(); p.voices.push({ end: b + 1, stop: click(out.ctx, out.mg, Math.max(out.ctx.currentTime, p.at + b - p.from), one) }); }
  while (p.notes.length && p.notes[0].t < t + .5) { const n = p.notes.shift(); p.voices.push({ end: n.t + n.dur + 1, stop: sound(out.ctx, out[n.k], n.k === 'bass' ? p.low : p.samples, n.k === 'bass' ? 'bass' : p.name, [n.midi], Math.max(out.ctx.currentTime, p.at + n.t - p.from), n.dur) }); }
  p.voices = p.voices.filter(v => v.end > t); if (t >= length()) { pause(); $('seek').value = 0; position(); }
}
function pause() {
  const p = playing; if (!p) return; const t = place(); playing = null; clearInterval(p.timer); p.voices.forEach(v => v.stop()); try { p.src?.stop(); } catch { } p.lines?.forEach(s => s.stop());
  $('seek').value = t; $('play').textContent = 'Play'; position();
}
function seek(t) { const was = !!playing; pause(); $('seek').value = t; position(); if (was) start(t); }
function position() {
  if (running) return; const t = place(); if (playing) $('seek').value = t;
  $('time').textContent = `${clock(t)} / ${clock(length())}`; $('seek').setAttribute('aria-valuetext', clock(t));
  if (!chart.length) return; head = t / FRAME; const i = chart.findIndex(s => s.start <= head && s.end > head);
  document.querySelector('#chart .play')?.classList.remove('play'); document.querySelector(`#chart [data-i="${i}"]`)?.classList.add('play');
  if (playing || t) { info = { level: 1 }; show(chart[i] ? name(chart[i]) : 'N', 1); }
  requestAnimationFrame(draw);
}
function follow() { if (!playing) return; position(); requestAnimationFrame(follow); }
$('play').onclick = () => playing ? pause() : start();
$('seek').oninput = e => seek(+e.target.value);
for (const [id, k] of [['recvol', 'rec'], ['chvol', 'chords'], ['metvol', 'met'], ['melodyvol', 'melody'], ['bassvol', 'bass']]) $(id).oninput = e => { mix[k] = +e.target.value; mix[k + 'On'] = mix[k] > 0; mixer(); save(); };
for (const [id, k] of [['recon', 'rec'], ['chon', 'chords'], ['meton', 'met'], ['melodyon', 'melody'], ['basson', 'bass']]) $(id).onclick = () => { mix[k + 'On'] = !mix[k + 'On']; if (mix[k + 'On'] && !mix[k]) mix[k] = 70; mixer(); save(); };
for (const b of $('insts').children) b.onclick = () => { mix.instrument = b.dataset.v; mixer(); save(); rechord(); };

// ---- melody and bass ----
const LONGEST = 360;            // seconds looked at, to stay within a phone's memory
$('findb').onclick = async () => {
  if (stemWorker || !rec?.buffer || !heard) return; const id = session, w = stemWorker = new Worker(new URL('stem-worker.js', document.baseURI), { type: 'module' }), tell = t => { $('findt').textContent = t; };
  const end = why => { if (stemWorker !== w) return false; w.terminate(); stemWorker = null; $('working').hidden = true; mixer(); if (why) fail('The melody and bass could not be found: ' + why); return true; };
  $('working').hidden = false; tell('Getting ready'); mixer();
  w.onerror = e => end(e.message || 'the search could not start');
  w.onmessage = ({ data: m }) => {
    if (m.type === 'progress') tell(`${m.stage}, ${Math.min(100, Math.round(m.part * 100))}%`);
    if (m.type === 'error') end(m.message);
    if (m.type === 'done' && end() && id === session && heard) {
      const audio = x => { const b = new AudioBuffer({ length: x.length, sampleRate: 44100 }); b.copyToChannel(x, 0); return b; };
      let e = 0; for (const v of m.bass) e += v * v; const boost = Math.max(1, Math.min(4, .08 / (Math.sqrt(e / m.bass.length) + 1e-6)));   // small speakers and microphones leave little bass
      lines = { boost, melody: m.melody, bass: m.bassNotes, bassH: m.bassH, sound: { melody: audio(m.voice), bass: audio(m.bass) } }; heard.post = m.post; pause(); settleChart(false);
    }
  };
  try {
    const n = Math.ceil(Math.min(LONGEST, rec.buffer.duration) * 44100), c = new OfflineAudioContext(1, n, 44100), s = c.createBufferSource(); s.buffer = rec.buffer; s.connect(c.destination); s.start();
    const y = (await c.startRendering()).getChannelData(0).slice(); if (stemWorker === w) w.postMessage({ y, post: heard.post, net: $('net').value, labels: labels.map(split) }, [y.buffer]);
  } catch (e) { end(e.message); }
};
function dropLines() { stemWorker?.terminate(); stemWorker = null; lines = null; $('working').hidden = true; }
$('findstop').onclick = () => { dropLines(); mixer(); };
$('adv').ontoggle = () => { mix.adv = $('adv').open; mixer(); save(); requestAnimationFrame(draw); };   // closed: the lines are neither drawn nor heard
function lineSounds() {   // the separated sound itself, on the same clock as the recording
  const p = playing; if (!p) return; p.lines?.forEach(s => s.stop()); p.lines = []; if (!lines?.sound || mix.lineNotes) return; const when = Math.max(p.at, out.ctx.currentTime + .03), from = p.from + when - p.at;
  for (const k of ['melody', 'bass']) if (from < lines.sound[k].duration) { const s = out.ctx.createBufferSource(); s.buffer = lines.sound[k]; s.connect(out[k]); s.start(when, from); p.lines.push(s); }
}
for (const [id, v] of [['asrec', false], ['asnotes', true]]) $(id).onclick = () => { mix.lineNotes = v; mixer(); save(); lineSounds(); rechord(); };
// The note under each chord, where the bass clearly plays another chord note than the root. A chord corrected by hand is left as written.
function basses() { for (const s of chart) if (s.label !== s.found || none(s.label)) delete s.bass; else if (lines?.bassH) { const n = inversion(lines.bassH, s.start, s.end, split(s.label)); if (n === null) delete s.bass; else s.bass = n; } }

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
  $('music').hidden = !!running || !chart.length; $('finding').hidden = !finding; $('nobeat').hidden = finding || !!grid; $('tempo').textContent = grid ? `${Math.round(grid.bpm)} BPM` : 'No beat';
  for (const id of ['half', 'double', 'signature', 'shift']) $(id).disabled = !grid; if (grid) $('signature').value = grid.meter; if (key) { $('tonic').value = key.tonic; $('mode').value = key.mode; }
  mixer();
}
function findBeat(post) {
  const C = labels.length, id = session; heard = post?.length ? { post, C, plain: chart.map(s => ({ ...s })) } : null; key = guessKey(); finding = !!heard; $('finding').textContent = 'Finding the beat'; facts();
  if (heard) beatWorker.postMessage({ type: 'finish', id, post, C });
}
// Draw up the chart again from what the engine heard, with beat and key as clues. Corrections made by hand stay.
function settleChart(newKey = true) {
  if (heard) {
    const L = labels.map(split), fixed = chart.filter(s => s.label !== s.found); let next = heard.plain.map(s => ({ ...s, label: s.found }));
    if (newKey) { const e = heard.plain.map(s => split(s.found)).filter(r => r[0] >= 0).map(([r, q]) => r * 2 + (/^(m(?!aj)|dim)/.test(q) ? 1 : 0)); key = keys(chordWeights(heard.post, L), [e[0], e.at(-1)])[0] || null; }
    if ($('clues').value === 'on') { next = []; rechart(heard.post, L, grid, key).forEach((c, t) => add(next, t, labels[c])); if (grid) snap(next); }
    for (const f of fixed) next = next.flatMap(s => { let a = Math.max(s.start, f.start), b = Math.min(s.end, f.end); if (b > a) { if (a - s.start < 2) a = s.start; if (s.end - b < 2) b = s.end; } return b <= a ? [s] : [{ ...s, end: a }, { start: a, end: b, found: s.found, label: f.label }, { ...s, start: b }].filter(p => p.end - p.start > .01); });
    chart = []; for (const s of next) { const p = chart.at(-1); if (p && p.label === s.label && p.end === s.start) p.end = s.end; else chart.push(s); }
  }
  basses(); version++; pick(-1); save(); facts(); position(); rechord();
}
function snap(list) {   // chord changes heard within a tenth of a second of a beat are moved onto it
  for (let i = 1; i < list.length; i++) { const t = list[i].start, b = grid.beats.reduce((p, q) => Math.abs(q / FRAME - t) < Math.abs(p / FRAME - t) ? q : p) / FRAME; if (Math.abs(b - t) < 1.1 && b > list[i - 1].start && b < list[i].end) list[i].start = list[i - 1].end = b; }
}
const beatEdit = how => { grid = regrid(grid, how); settleChart(false); };
$('half').onclick = () => beatEdit('half'); $('double').onclick = () => beatEdit('double'); $('shift').onclick = () => beatEdit('shift'); $('signature').onchange = e => beatEdit(+e.target.value);
$('tonic').replaceChildren(...ROOTS.map((n, i) => new Option(n, i))); $('tonic').onchange = $('mode').onchange = () => { const mode = $('mode').value; key = { tonic: +$('tonic').value, mode, minor: ['minor', 'dorian', 'phrygian'].includes(mode) }; settleChart(false); };
$('clues').onchange = () => settleChart(false);

// ---- options, saving, export ----
$('stay').onchange = e => { worker.postMessage({ type: 'stay', stay: +e.target.value }); save(); };
$('net').onchange = e => { ready = false; buttons(); worker.postMessage({ type: 'load', net: e.target.value }); save(); };
function save() { try { localStorage.setItem(KEY, JSON.stringify({ stay: $('stay').value, net: $('net').value, mic: micId, chart, marks, now, mix, key, lines: lines && Object.fromEntries(['melody', 'bass'].map(k => [k, lines[k].map(n => ({ t: +n.t.toFixed(2), end: +n.end.toFixed(2), midi: n.midi }))])), clues: $('clues').value, grid: grid && { ...grid, beats: grid.beats.map(b => +b.toFixed(3)), strong: grid.strong.map(b => +b.toFixed(2)) } })); } catch { } }
const table = () => ['start_ms,end_ms,state,detected_label,edited_label,bar', ...chart.map(s => [Math.round(s.start * FRAME * 1e3), Math.round(s.end * FRAME * 1e3), none(s.found) ? 'no_chord' : 'chord', s.found + (s.bass >= 0 ? '/' + ROOTS[s.bass] : ''), s.label !== s.found ? s.label : '', grid ? barAt(s.start * FRAME + .15) : ''].join())].join('\n');
async function copy(b, text) { const was = b.textContent; try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch { b.textContent = 'Copy blocked'; } setTimeout(() => b.textContent = was, 1500); }
function barChart() {   // four bars to a line; % means the chord from the bar before goes on
  const n = barAt(1e9), at = Array.from({ length: n + 1 }, () => []); let last = '';
  for (const s of chart) { const b = barAt(s.start * FRAME + .15), l = none(s.label) ? '-' : name(s); if (l !== last || !at[b].length) at[b].push(l); last = l; }
  const lines = []; for (let b = 1; b <= n; b += 4) lines.push('| ' + at.slice(b, b + 4).map(x => x.join(' ') || '%').join(' | ') + ' |');
  return [$('facts').textContent, at[0].some(l => l !== '-') ? 'Before bar 1: ' + at[0].filter(l => l !== '-').join(' ') : '', ...lines].filter(Boolean).join('\n');
}
$('copy').onclick = e => copy(e.target, grid ? barChart() : chart.filter(s => !none(s.label)).map(s => `${clock(s.start * FRAME)}  ${name(s)}`).join('\n'));
$('report').onclick = e => {
  const mid = [...ms].sort((a, b) => a - b)[ms.length >> 1] || 0, near = m => [-16, -12, -8, -4, 0].map(k => log[m + k]).filter(Boolean).map(r => r.map(x => x.join(' ')).join(' / ')).join(' | ');
  copy(e.target, `Chord finder report\nspeed ${$('stay').value}, types ${$('net').value}, ${mid.toFixed(0)} ms per step, ${navigator.userAgent}\n${$('used').textContent}\n${$('facts').textContent || 'no tempo or key'}, clues ${$('clues').value}\n\nMissed marks (${marks.length}), best guesses in the 1.5 s before each:\n${marks.map(m => `${(m * FRAME).toFixed(1)} s: ${near(m)}`).join('\n') || 'none'}\n\n${table()}`);
};
$('clear').onclick = () => { pause(); dropLines(); session++; finding = false; rec = grid = key = heard = null; wave = []; head = null; $('chord').className = 'idle'; $('chord').textContent = 'Play a song nearby and tap Listen'; $('sub').textContent = ''; tail = []; chart = []; marks = []; sel = -1; $('edit').hidden = true; save(); render(); facts(); };
setInterval(() => { if (ms.length) { const m = [...ms].sort((a, b) => a - b)[ms.length >> 1]; $('speed').textContent = `Each step takes ${m.toFixed(0)} ms here (${m < 93 ? 'keeping up' : 'updates less often on this device'}).`; } }, 2000);
$('csv').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([table()], { type: 'text/csv' })); a.download = 'chords.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
try {
  const o = JSON.parse(localStorage.getItem(KEY)); if (o) { $('stay').value = o.stay; if (o.net !== $('net').value) { $('net').value = o.net; $('net').onchange({ target: $('net') }); } micId = o.mic || ''; chart = o.chart || []; marks = o.marks || []; now = o.now || 0; Object.assign(mix, o.mix); $('adv').open = mix.adv; grid = o.grid || null; lines = o.lines || null; if (chart.length) head = 0; key = o.key || null; $('clues').value = o.clues || 'on'; started = chart.length > 0; }
} catch { }
facts(); buttons(); render(); $('seek').max = length(); listMics(); new ResizeObserver(draw).observe(cv);
