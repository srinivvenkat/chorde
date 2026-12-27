// Live chord engine. No DOM or Android/browser APIs, so the page, the tests and a later app share it.
// audio -> 22.05 kHz -> log constant-Q frames (as BTC was trained on) -> BTC over the last 10 s
//   -> a quick label for the screen, and a better label for the history once ~1.5 s more has been heard.

import { LOW, lowEnd } from './bass.js';

export const SR = 22050, HOP = 2048, FRAME = HOP / SR;
const BINS = 144, WIN = 108;
const TAIL = 1364;            // samples heard after the newest frame's centre, as in BTC's training clips
const OPEN = 6;               // newest frames whose analysis window still reaches past the sound heard
const PAD = -2.2279;          // feature mean: what BTC sees where there is no audio yet
const TARGET = 0.12, MAXGAIN = 100;  // BTC is level-sensitive, so quiet microphones are scaled up
const LOOK = 2;               // frames of look-ahead for the live label
const A = 4, B = 16;          // look-ahead range averaged for the history label
const COMMIT = 24;            // frames after which a history label no longer changes

const SHARP = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const QUAL = ['m', '', 'dim', 'aug', 'm6', '6', 'm7', 'm(maj7)', 'maj7', '7', 'dim7', 'm7♭5', 'sus2', 'sus4'];
export function labels(net) {
  if (net === 'triads') return [...Array(24)].map((_, i) => SHARP[i >> 1] + (i % 2 ? 'm' : '')).concat('N');
  return [...Array(168)].map((_, i) => SHARP[Math.floor(i / 14)] + QUAL[i % 14]).concat('?', 'N');
}

// ---- constant-Q kernels, matching librosa.cqt ----
// Each new block of sound is added into the frames it belongs to, so nothing is computed twice.
let KERN;
function kernels() {
  if (KERN) return KERN;
  const r = 2 ** (1 / 24), a = (r * r - 1) / (r * r + 1);
  return KERN = [...Array(BINS)].map((_, b) => {
    const f = 32.70319566257483 * 2 ** (b / 24), L = SR / (a * f), lo = Math.floor(-L / 2), n = Math.floor(L / 2) - lo;
    const re = new Float32Array(n), im = new Float32Array(n); let sum = 0;
    for (let i = 0; i < n; i++) sum += .5 - .5 * Math.cos(2 * Math.PI * i / n);
    for (let i = 0; i < n; i++) {
      const w = (.5 - .5 * Math.cos(2 * Math.PI * i / n)) / sum * Math.sqrt(L), ph = 2 * Math.PI * f * (lo + i) / SR;
      re[i] = w * Math.cos(ph); im[i] = w * Math.sin(ph);
    }
    return { lo, re, im };
  });
}

// ---- streaming resampler (windowed sinc) ----
export class Resampler {
  constructor(from, to = SR) {
    this.r = from / to; this.pos = 0; this.half = Math.ceil(16 * Math.max(1, this.r)); this.buf = new Float32Array(this.half);
    const P = this.P = 256, cut = Math.min(1, 1 / this.r) * .94; this.tab = [];
    for (let p = 0; p <= P; p++) {
      const t = new Float32Array(2 * this.half); let s = 0;
      for (let i = 0; i < t.length; i++) { const x = i - this.half + 1 - p / P, w = Math.abs(x) < this.half ? .5 + .5 * Math.cos(Math.PI * x / this.half) : 0; t[i] = w * cut * (x ? Math.sin(Math.PI * x * cut) / (Math.PI * x * cut) : 1); s += t[i]; }
      for (let i = 0; i < t.length; i++) t[i] /= s;
      this.tab.push(t);
    }
    this.pos = this.half;
  }
  push(x) {
    const b = new Float32Array(this.buf.length + x.length); b.set(this.buf); b.set(x, this.buf.length);
    const out = [], h = this.half;
    while (this.pos + h < b.length) {
      const i = Math.floor(this.pos), t = this.tab[Math.round((this.pos - i) * this.P)]; let s = 0;
      for (let k = 0; k < t.length; k++) s += t[k] * b[i - h + 1 + k];
      out.push(s); this.pos += this.r;
    }
    const cut = Math.max(0, Math.floor(this.pos) - h); this.buf = b.slice(cut); this.pos -= cut;
    return out;
  }
}

export class Engine {
  // run(Float32Array 108x144) -> Promise<Float32Array 108xC>
  constructor({ sampleRate, run, net = 'triads', stay = .7 }) {
    this.rs = new Resampler(sampleRate); this.run = run; this.labels = labels(net); this.C = this.labels.length; this.NONE = this.C - 1;
    this.stay = stay; this.y = new Float32Array(1 << 17); this.base = 0; this.len = 0;   // y holds samples base..base+len
    this.feat = []; this.level = []; this.tone = []; this.next = 0;   // per frame: features, loudness; index of next frame
    this.sum = []; this.cnt = []; this.prov = []; this.low = [];
    this.alpha = new Float64Array(this.C).fill(1 / this.C); this.post = []; this.seen = -1; this.path = []; this.done = 0; kernels();
  }
  // Feed audio. Resolves to an update for the screen, or null if no new frame was completed.
  async push(x) {
    const s = this.rs.push(x);
    if (this.len + s.length > this.y.length) { const drop = Math.min(this.len, this.y.length >> 1); this.y.copyWithin(0, drop, this.len); this.base += drop; this.len -= drop; }
    this.y.set(s, this.len); this.len += s.length;
    let fresh = 0;
    while (this.next * HOP + TAIL <= this.base + this.len) { this.analyse(this.next++); fresh++; }
    return fresh ? this.infer(fresh) : null;
  }
  // Open frame t, and add the newest block of sound to every frame it still reaches.
  analyse(t) {
    const end = t * HOP + TAIL;
    let e = 0; for (let i = end - HOP; i < end; i++) { const v = this.at(i); e += v * v; } this.level[t] = Math.sqrt(e / HOP);
    this.feat[t] = { re: new Float64Array(BINS), im: new Float64Array(BINS), mag: new Float32Array(BINS) };
    for (let k = Math.max(0, t - OPEN); k <= t; k++) {
      const F = this.feat[k], c = k * HOP, had = k === t ? -Infinity : end - HOP;
      for (let b = 0; b < BINS; b++) {
        const K = KERN[b], s0 = c + K.lo, i0 = Math.max(0, had - s0, this.base - s0), i1 = Math.min(K.re.length, end - s0);
        if (i1 <= i0) continue;
        let re = 0, im = 0; const y = this.y, o = s0 - this.base, kr = K.re, ki = K.im;
        for (let i = i0; i < i1; i++) { const v = y[o + i]; re += v * kr[i]; im += v * ki[i]; }
        F.re[b] += re; F.im[b] += im; F.mag[b] = Math.hypot(F.re[b], F.im[b]);
      }
    }
    if (t >= OPEN) this.low[t - OPEN] = lowEnd(this.feat[t - OPEN].mag);   // complete by now
    if (t > WIN + 8) this.feat[t - WIN - 8] = undefined;
    this.tone[t] = this.tonality(t);
  }
  // How much steady notes stand out from their neighbours over the last second: near 0 for noise.
  tonality(t) {
    const m = new Float64Array(BINS), a = Math.max(0, t - 10), n = t - a + 1; let v = 0, c = 0;
    for (let i = a; i <= t; i++) for (let b = 40; b < BINS; b++) m[b] += Math.log(this.feat[i].mag[b] + 1e-7) / n;
    for (let b = 46; b < BINS - 6; b++) { let s = 0; for (let k = -6; k <= 6; k++) s += m[b + k]; v += (m[b] - s / 13) ** 2; c++; }
    return n < 5 ? 1 : Math.sqrt(v / c);
  }
  at(i) { i -= this.base; return i >= 0 && i < this.len ? this.y[i] : 0; }
  gain(t) {
    const w = this.level.slice(Math.max(0, t - WIN + 1), t + 1).sort((a, b) => a - b), q = w[Math.floor(w.length * .75)] || 0;
    return Math.min(MAXGAIN, TARGET / Math.max(q, 1e-6));
  }
  async infer(fresh) {
    const t = this.next - 1, a = Math.max(0, t - WIN + 1), n = t - a + 1, x = new Float32Array(WIN * BINS).fill(PAD), g = this.gain(t);
    for (let i = 0; i < n; i++) { const f = this.feat[a + i]; for (let b = 0; b < BINS; b++) x[i * BINS + b] = Math.log(f.mag[b] * g + 1e-6); }
    const p = await this.run(x), C = this.C, row = i => p.subarray((i - a) * C, (i - a + 1) * C), quiet = i => this.level[i] < 2e-4 || this.tone[i] < .3;   // silence, or noise with no steady notes
    for (let i = a; i <= t; i++) {
      const la = t - i; if (la > B + fresh) continue;
      const r = quiet(i) ? this.none() : row(i);
      if (la < A) this.prov[i] = Float32Array.from(r);
      else if (la <= B || !this.cnt[i]) { const s = this.sum[i] ||= new Float32Array(C); for (let c = 0; c < C; c++) s[c] += r[c]; this.cnt[i] = (this.cnt[i] || 0) + 1; }
    }
    // live label: a running belief over chords, using only what has been heard
    for (let i = this.seen + 1; i <= t - LOOK; i++) {
      const r = quiet(i) ? this.none() : row(Math.max(a, i)), sw = (1 - this.stay) / (C - 1); let z = 0;
      for (let c = 0; c < C; c++) { const v = (this.alpha[c] * this.stay + (1 - this.alpha[c]) * sw) * (r[c] + 1e-4); this.alpha[c] = v; z += v; }
      for (let c = 0; c < C; c++) this.alpha[c] /= z;
      this.seen = i;
    }
    const from = this.done; this.smooth(t);
    const top = [...this.alpha.keys()].sort((i, j) => this.alpha[j] - this.alpha[i]).slice(0, 3);
    return { t, live: top[0], conf: this.alpha[top[0]], top: top.map(c => [c, this.alpha[c]]), level: this.level[t], tone: this.tone[t], from, path: this.path.slice(from), done: this.done };
  }
  // A finished recording in one go: overlapping 10 s windows, averaged. Returns one row of probabilities per frame, all zero where it is silent.
  async whole(x, sampleRate) {
    const C = this.C, sum = [], weight = []; let next = 0;
    const window = async (a, n) => {
      const f = new Float32Array(WIN * BINS).fill(PAD), g = this.gain(a + n - 1); for (let i = 0; i < n; i++) for (let b = 0; b < BINS; b++) f[i * BINS + b] = Math.log(this.feat[a + i].mag[b] * g + 1e-6);
      const p = await this.run(f); for (let i = 0; i < n; i++) { const w = Math.min(i + 1, WIN - i), s = sum[a + i] ||= new Float32Array(C); for (let c = 0; c < C; c++) s[c] += w * p[i * C + c]; weight[a + i] = (weight[a + i] || 0) + w; }
    };
    for (let i = 0; i < x.length + sampleRate / 10; i += 4096) {
      const s = this.rs.push(i < x.length ? x.subarray(i, i + 4096) : new Float32Array(4096)); if (this.len + s.length > this.y.length) { const drop = this.y.length >> 1; this.y.copyWithin(0, drop, this.len); this.base += drop; this.len -= drop; }
      this.y.set(s, this.len); this.len += s.length;
      while (this.next * HOP + TAIL <= this.base + this.len) { this.analyse(this.next++); if (this.next >= next + WIN + OPEN) { await window(next, WIN); next += WIN / 4; } }
    }
    const T = this.next; if (T > WIN) { if (!next) await window(0, WIN); await window(T - WIN, WIN); } else await window(0, T);
    const P = new Float32Array(T * C); for (let i = 0; i < T; i++) if (this.level[i] > 2e-4 && this.tone[i] > .3) for (let c = 0; c < C; c++) P[i * C + c] = sum[i][c] / weight[i]; return P;
  }
  none() { const r = new Float32Array(this.C); r[this.NONE] = 1; return r; }
  average(i) { const k = this.cnt[i]; return k ? this.sum[i].map(v => v / k) : this.prov[i]; }
  // chord probabilities of every frame so far, one row per frame, for the pass made after listening stops
  posteriors() { const T = this.path.length, P = new Float32Array(T * this.C); for (let i = 0; i < T; i++) P.set(this.post[i] || this.average(i), i * this.C); return P; }
  // the low end of every frame, for finding bass notes
  lows() { const T = this.path.length, o = new Uint8Array(T * LOW); for (let i = 0; i < T; i++) o.set(this.low[i] || lowEnd(this.feat[i].mag), i * LOW); return o; }
  // history labels: best path over the frames that are still open
  smooth(t) {
    const C = this.C, s = Math.log(.7), w = Math.log(.3 / (C - 1)), from = this.done, back = []; let d = new Float64Array(C);
    if (from) { d.fill(w); d[this.path[from - 1]] = s; }
    for (let i = from; i <= t; i++) {
      const src = this.cnt[i] ? this.sum[i] : this.prov[i], k = this.cnt[i] || 1; let j = 0; for (let c = 1; c < C; c++) if (d[c] > d[j]) j = c;
      const nd = new Float64Array(C), bk = new Uint8Array(C), first = i === from;
      for (let c = 0; c < C; c++) { const st = first ? d[c] : d[c] + s, sw = first ? -1e9 : d[j] + w; bk[c] = st >= sw ? c : j; nd[c] = Math.max(st, sw) + Math.log(src[c] / k + 1e-4); }
      back.push(bk); d = nd;
    }
    let c = d.indexOf(Math.max(...d));
    for (let i = t; i >= from; i--) { this.path[i] = c; c = back[i - from][c]; }
    const lim = Math.max(this.done, t - COMMIT); for (let i = this.done; i < lim; i++) { this.post[i] = this.average(i); this.sum[i] = this.prov[i] = undefined; } this.done = lim;
  }
}
