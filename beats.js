// Beats, bars, time signature and key. No browser APIs. Sound comes in at 22.05 kHz.
// Beat This! (Foscarin et al., ISMIR 2024) scores each 20 ms frame as beat and downbeat;
// the rest of this file turns those scores into a steady grid, and chords into a key.
export const FPS = 50;
const HOP = 441, N = 1024, MELS = 128, SPAN = 1000, EDGE = 6;

// ---- log-mel spectrogram, matching torchaudio's MelSpectrogram as used in training ----
const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N)), SIN = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / N));
const WINDOW = Float64Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / N)), REV = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 0; b < 10; b++) r |= (i >> b & 1) << 9 - b; return r; });
function fft(re, im) {
  for (let s = 2; s <= N; s *= 2) for (let i = 0, h = s / 2, st = N / s; i < N; i += s) for (let k = 0; k < h; k++) {
    const c = COS[k * st], d = SIN[k * st], a = i + k, b = a + h, x = re[b] * c - im[b] * d, y = re[b] * d + im[b] * c;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}
const BANDS = (() => {   // slaney mel scale, 30 Hz to 11 kHz
  const mel = f => f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27), hz = m => m < 15 ? m * 200 / 3 : 1000 * Math.exp((m - 15) * Math.log(6.4) / 27);
  const lo = mel(30), hi = mel(11000), p = Array.from({ length: MELS + 2 }, (_, i) => hz(lo + (hi - lo) * i / (MELS + 1)));
  return Array.from({ length: MELS }, (_, m) => { const w = []; for (let k = 0; k <= N / 2; k++) { const f = k * 11025 / (N / 2), v = Math.min((f - p[m]) / (p[m + 1] - p[m]), (p[m + 2] - f) / (p[m + 2] - p[m + 1])); if (v > 0) w.push([k, v]); } return w; });
})();
export class Mel {   // streaming: push sound, rows of 128 values collect in .rows
  constructor() { this.buf = new Float32Array(1 << 16); this.len = N / 2; this.rows = []; this.first = true; }
  push(x) {
    if (this.len + x.length > this.buf.length) { const b = new Float32Array((this.len + x.length) * 2); b.set(this.buf.subarray(0, this.len)); this.buf = b; }
    this.buf.set(x, this.len); this.len += x.length;
    if (this.first && this.len >= N + 1) { for (let i = 0; i < N / 2; i++) this.buf[i] = this.buf[N - i]; this.first = false; }   // mirrored start
    if (this.first) return; let p = 0; for (; p + N <= this.len; p += HOP) this.rows.push(this.row(p)); this.buf.copyWithin(0, p, this.len); this.len -= p;
  }
  row(p) {
    const re = new Float64Array(N), im = new Float64Array(N), out = new Float32Array(MELS); for (let i = 0; i < N; i++) re[REV[i]] = this.buf[p + i] * WINDOW[i]; fft(re, im);
    for (let m = 0; m < MELS; m++) { let s = 0; for (const [k, w] of BANDS[m]) s += w * Math.hypot(re[k], im[k]); out[m] = Math.log1p(1000 * s / Math.sqrt(N)); }
    return out;
  }
}

// Scores the rows as they arrive: 20 s at a time, moving on by 10 s, and keeping the middle of each stretch.
// run(Float32Array T x 128, T) -> { beat, downbeat }, one score per frame.
export class Tracker {
  constructor(run) { this.run = run; this.rows = []; this.beat = []; this.down = []; this.end = 0; }
  // Scores one more stretch. Resolves to true if there was one to do; last: also do what is left at the end.
  async step(last) {
    const T = this.rows.length, end = Math.min(T, this.end ? this.end + SPAN / 2 : 400); if (end <= this.end || (!last && T < (this.end ? this.end + SPAN / 2 : 400))) return false;
    const s = Math.max(0, end - SPAN), n = end - s, x = new Float32Array((n + 2 * EDGE) * MELS); for (let i = 0; i < n; i++) x.set(this.rows[s + i], (i + EDGE) * MELS);
    const r = await this.run(x, n + 2 * EDGE); for (let i = s ? SPAN / 4 : 0; i < n; i++) { this.beat[s + i] = r.beat[i + EDGE]; this.down[s + i] = r.downbeat[i + EDGE]; }
    this.end = end; return true;
  }
}

const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
function peaks(x) { const o = []; for (let i = 0; i < x.length; i++) { if (x[i] <= 0) continue; let top = true; for (let k = -3; k <= 3; k++) if (x[i + k] > x[i] || (k < 0 && x[i + k] === x[i])) top = false; if (top) o.push(i); } return o; }

const CHANGE = 2;  // weight of a chord change when looking for the first beat of a bar
const SURE = -1;   // lowest average score at which a beat is reported at all
// The best chain of beats at about one beat every P frames; the spacing may drift slowly.
function chain(at, P) {
  const T = at.length, best = new Float64Array(T), back = new Int32Array(T).fill(-1), lp = new Float64Array(T).fill(Math.log2(P)), lo = Math.round(P * .8), hi = Math.round(P * 1.25), L = Float64Array.from({ length: hi + 1 }, (_, i) => Math.log2(i || 1));
  for (let i = 0; i < T; i++) {
    let b = i < hi ? 0 : -1e9, k = -1;
    for (let j = Math.max(0, i - hi); j <= i - lo; j++) { const v = best[j] - 300 * (L[i - j] - lp[j]) ** 2; if (v > b) { b = v; k = j; } }
    best[i] = b + at[i]; back[i] = k; if (k >= 0) lp[i] = .85 * lp[k] + .15 * L[i - k];
  }
  let e = T - 1; for (let i = Math.max(0, T - hi); i < T; i++) if (best[i] > best[e]) e = i;
  const frames = []; for (let i = e; i >= 0; i = back[i]) frames.unshift(i); return { frames, score: best[e] };
}
// A steady grid through the scores: every beat, including ones that were not clearly heard.
// Returns null when there is no steady beat, else { beats: [seconds], phase: [place in the bar, 0 = first], meter, bpm }.
// change(a, b, c): how much the chord differs between a..b and b..c seconds, 0 to 1. Chords tend to change on the first beat of a bar.
export function grid({ beat, down }, { change = null } = {}) {
  const T = beat.length, at = Float32Array.from(beat, v => Math.max(-4, Math.min(4, v)) + .6); let win = null;
  if (peaks(beat).length < 6) return null;
  for (let bpm = 52; bpm < 216; bpm *= 1.06) {   // try every speed, and keep the one whose beats land on the highest scores
    const c = chain(at, 60 * FPS / bpm), v = c.score - .08 * T * Math.log2(bpm / 112) ** 2; if (!win || v > win.v) win = { ...c, v };
  }
  let f = win.frames; if (f.length < 6 || f.reduce((s, i) => s + at[i], 0) / f.length < SURE) return null;
  const beats = f.map((_, i) => {   // straight-line fit over neighbouring beats, finer than the 20 ms frames
    let n = 0, sx = 0, sy = 0, xx = 0, xy = 0; for (let k = Math.max(0, i - 4); k <= Math.min(f.length - 1, i + 4); k++) { const x = k - i, w = 1 / (1 + Math.exp(-beat[f[k]])) + .02; n += w; sx += w * x; sy += w * f[k]; xx += w * x * x; xy += w * x * f[k]; }
    const d = n * xx - sx * sx; return (d ? (sy * xx - sx * xy) / d : f[i]) / FPS;
  });
  const strong = f.map(i => { let m = -20; for (let k = -3; k <= 3; k++) m = Math.max(m, down[i + k] ?? -20); return m; }).map((m, i) => {
    const c = change && i && i < beats.length - 1 ? change(beats[i - 1], beats[i], beats[i + 1]) : .3; return 1 / (1 + Math.exp(-m - CHANGE * (c - .3)));
  });
  const bar = bars(strong);
  return { beats, ...bar, strong, bpm: 60 / median(beats.slice(1).map((b, i) => b - beats[i])) };
}
// Which beat starts each bar, and how many beats a bar has. A bar may be cut short, at a cost.
export function bars(strong, only = 0) {
  let win = null;
  for (const [M, prior] of [[2, -3], [3, -.5], [4, 0], [5, -4], [6, -2], [7, -5]]) {
    if (only && M !== only) continue;
    const hit = p => Math.log(p * .96 + .02), miss = p => Math.log((1 - p) * .96 + .02); let d = new Float64Array(M).fill(prior), bk = [];
    for (const p of strong) {
      const n = new Float64Array(M), b = new Int8Array(M);
      for (let c = 0; c < M; c++) { let q = (c + M - 1) % M, v = d[q]; if (c === 0) for (let j = 0; j < M; j++) if (d[j] - 6 > v) { v = d[j] - 6; q = j; } n[c] = v + (c ? miss(p) : hit(p)); b[c] = q; }
      bk.push(b); d = n;
    }
    let c = d.indexOf(Math.max(...d)); const score = d[c]; if (win && score <= win.score) continue;
    const phase = []; for (let i = strong.length - 1; i >= 0; i--) { phase[i] = c; c = bk[i][c]; } win = { score, meter: M, phase };
  }
  return { meter: win.meter, phase: win.phase };
}

// Corrections by ear: 'half' or 'double' the speed, move the first beat of the bar by one ('shift'), or set the beats in a bar (a number).
export function regrid(g, how) {
  const { beats } = g; let { strong, meter, phase } = g;
  if (how === 'shift') return { ...g, phase: phase.map(p => (p + meter - 1) % meter) };
  if (typeof how === 'number') return { ...g, ...bars(strong, how) };
  if (how === 'half') {
    const odd = beats.reduce((s, _, i) => s + (i % 2 ? 1 : -1) * strong[i], 0) > 0 ? 1 : 0, keep = (_, i) => i % 2 === odd;
    return beats.length < 8 ? g : { ...g, beats: beats.filter(keep), strong: strong = strong.filter(keep), ...bars(strong), bpm: g.bpm / 2 };
  }
  const twice = (a, mid) => a.flatMap((v, i) => i ? [mid(a[i - 1], v), v] : [v]); strong = twice(strong, () => .05);
  return { ...g, beats: twice(beats, (a, b) => (a + b) / 2), strong, ...bars(strong), bpm: g.bpm * 2 };
}

// ---- chords as evidence ----
const FRAME = 2048 / 22050, MINOR = /^(m(?!aj)|dim)/;
export function changeOf(post, C) {
  const mean = (a, b) => { const v = new Float32Array(C), i0 = Math.max(0, Math.round(a / FRAME)), i1 = Math.min(post.length / C, Math.max(i0 + 1, Math.round(b / FRAME))); for (let i = i0; i < i1; i++) for (let c = 0; c < C; c++) v[c] += post[i * C + c] / (i1 - i0); return v; };
  return (a, b, c) => { const x = mean(a, b), y = mean(b, c); let s = 0; for (let k = 0; k < C; k++) s += Math.min(x[k], y[k]); return 1 - s; };
}
// How well a triad on each step above the tonic fits: [major, minor] for 12 steps.
const FIT = {
  major: [[1, -.5], [-.6, -.8], [-.1, .45], [-.3, -.8], [-.2, .35], [.8, -.1], [-.8, -.6], [.8, -.1], [-.2, -.8], [-.1, .6], [.3, -.8], [-.6, -.4]],
  minor: [[-.4, 1], [-.1, -.8], [-.5, -.1], [.6, -.8], [-.8, -.5], [.2, .65], [-.8, -.8], [.35, .45], [.65, -.6], [-.7, -.3], [.65, -.2], [-.6, -.8]],
};
// weights: 24 numbers, time spent on each root's major then minor chord. Returns the keys, best first.
// ends: indexes (root * 2 + minor) of the first and last chord, which are often the home chord.
export function keys(weights, ends = []) {
  const total = weights.reduce((a, b) => a + b, 0); if (total < 3) return []; const o = [], w = (k, m) => weights[(k % 12) * 2 + m] / total;
  for (let tonic = 0; tonic < 12; tonic++) for (const mode of ['major', 'minor']) {
    let s = 0; for (let d = 0; d < 12; d++) for (const m of [0, 1]) s += Math.sqrt(w(tonic + d, m)) * FIT[mode][d][m];
    for (const e of ends) if (e === tonic * 2 + (mode === 'minor')) s += .12;
    let name = mode; const p = (d, m) => w(tonic + d, m);
    if (mode === 'major') { if (p(10, 0) > .07 && p(10, 0) > p(7, 0)) name = 'mixolydian'; else if (p(2, 0) > .1 && p(2, 0) > 2 * p(5, 0)) name = 'lydian'; }
    else { if (p(5, 0) > .07 && p(5, 0) > p(5, 1) && p(5, 0) > p(8, 0)) name = 'dorian'; else if (p(1, 0) > .1 && p(1, 0) > p(7, 0) + p(7, 1)) name = 'phrygian'; }
    o.push({ tonic, mode: name, minor: mode === 'minor', score: s });
  }
  return o.sort((a, b) => b.score - a.score);
}
export function chordWeights(post, labels) {   // labels: [root 0-11 or -1, quality] for each chord
  const C = labels.length, w = new Float64Array(24); for (let i = 0; i < post.length; i += C) for (let c = 0; c < C; c++) if (labels[c][0] >= 0) w[labels[c][0] * 2 + (MINOR.test(labels[c][1]) ? 1 : 0)] += post[i + c] ** 2 * FRAME;
  return w;
}
export const keyFit = ([r, q], key) => FIT[key.minor ? 'minor' : 'major'][(r - key.tonic + 12) % 12][MINOR.test(q) ? 1 : 0];
// Best chord for every frame, given where the beats fall and which chords the key contains.
export function rechart(post, labels, g, key, { on = -3, half = -4.5, off = -6, first = 1.5, fit = .5 } = {}) {
  const C = labels.length, T = post.length / C, cost = new Float64Array(T).fill(g ? off : -3.4), bonus = new Float64Array(C);
  if (g) g.beats.forEach((b, i) => {
    const put = (t, v) => { const c = t / FRAME; for (let k = Math.floor(c - .5); k <= Math.ceil(c + .5); k++) if (k >= 0 && k < T && Math.abs(k - c) <= 1) cost[k] = Math.max(cost[k], v); };
    put(b, on + (g.phase[i] ? 0 : first)); if (i) put((b + g.beats[i - 1]) / 2, half);
  });
  if (key) labels.forEach((l, c) => { bonus[c] = l[0] < 0 ? 0 : fit * keyFit(l, key); });
  let d = new Float64Array(C); const back = [];
  for (let i = 0; i < T; i++) {
    let j = 0; for (let c = 1; c < C; c++) if (d[c] > d[j]) j = c; const n = new Float64Array(C), b = new Uint8Array(C);
    for (let c = 0; c < C; c++) { const sw = d[j] + cost[i]; b[c] = d[c] >= sw ? c : j; n[c] = Math.max(d[c], sw) + Math.log(post[i * C + c] + 1e-3) + bonus[c]; }
    back.push(b); d = n;
  }
  let c = d.indexOf(Math.max(...d)); const path = new Array(T); for (let i = T - 1; i >= 0; i--) { path[i] = c; c = back[i][c]; } return path;
}
