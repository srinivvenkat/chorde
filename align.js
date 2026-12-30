// When notes start: puts chord changes where they are played, and finds where a held chord is played again. No browser APIs.
import { split, plain, none, NOTES } from './chords.js';
const SR = 22050, HOP = 512, FRAME = 2048 / SR, LO = 45, NOTE = 52;   // four hops to a chord frame; notes from A2 to C7
export const RISE = 56;   // bytes kept for each chord frame: 14 for each hop, being 12 for the notes and 2 for the sound as a whole

function fft(N) {   // loudness of every frequency in two windows of N samples, starting at a and b
  const C = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N)), S = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / N)), W = Float64Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / N)), bits = Math.log2(N);
  const rev = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 0; b < bits; b++) r |= (i >> b & 1) << bits - 1 - b; return r; }), re = new Float64Array(N), im = new Float64Array(N);
  return (y, a, b, A, B) => {
    for (let i = 0; i < N; i++) { re[rev[i]] = y[a + i] * W[i]; im[rev[i]] = y[b + i] * W[i]; }
    for (let s = 2; s <= N; s *= 2) for (let i = 0, h = s / 2, st = N / s; i < N; i += s) for (let k = 0; k < h; k++) { const c = C[k * st], d = S[k * st], p = i + k, q = p + h, x = re[q] * c - im[q] * d, z = re[q] * d + im[q] * c; re[q] = re[p] - x; im[q] = im[p] - z; re[p] += x; im[p] += z; }
    for (let k = 0; k <= N / 2; k++) { const l = (N - k) % N; A[k] = Math.hypot(re[k] + re[l], im[k] - im[l]) / N; B[k] = Math.hypot(im[k] + im[l], re[l] - re[k]) / N; }
  };
}
const LONG = 4096, SHORT = 1024, BAND = Array.from({ length: NOTE }, (_, i) => { const k = m => Math.max(1, Math.round(440 * 2 ** ((m - 69) / 12) * LONG / SR)), a = k(LO + i - .5); return [a, Math.max(a + 1, k(LO + i + .5))]; });

export class Attacks {   // streaming: push sound at 22.05 kHz, then rise() gives the bytes
  constructor() { this.y = new Float32Array(1 << 16); this.len = LONG / 2; this.notes = []; this.sound = []; this.power = this.count = 0; this.big = fft(LONG); this.small = fft(SHORT); this.m = [0, 1].map(() => new Float64Array(LONG / 2 + 1)); this.s = [0, 1].map(() => new Float64Array(SHORT / 2 + 1)); }
  push(x) {
    if (this.len + x.length > this.y.length) { const y = new Float32Array((this.len + x.length) * 2); y.set(this.y.subarray(0, this.len)); this.y = y; }
    this.y.set(x, this.len); this.len += x.length; for (let i = 0; i < x.length; i += 7) { this.power += x[i] * x[i]; this.count++; }
    let p = 0; const mid = (LONG - SHORT) / 2, gain = 300 / (Math.sqrt(this.power / Math.max(1, this.count)) + 1e-6);
    for (; p + LONG + HOP * 2 <= this.len; p += HOP * 2) {   // two hops at a time
      this.big(this.y, p, p + HOP, ...this.m); for (const m of this.m) this.notes.push(Float32Array.from(BAND, ([a, b]) => { let v = 0; for (let k = a; k < b; k++) if (m[k] > v) v = m[k]; return v; }));
      for (let h = 0; h < 4; h += 2) { this.small(this.y, p + mid + h * HOP / 2, p + mid + (h + 1) * HOP / 2, ...this.s); for (const m of this.s) { const l = Float32Array.from(m, v => Math.log1p(gain * v)); let s = 0; if (this.last) for (let k = 2; k < l.length; k++) s += Math.max(0, l[k] - this.last[k]); this.sound.push(s / l.length); this.last = l; } }
    }
    this.y.copyWithin(0, p, this.len); this.len -= p;
  }
  rise() {   // how much louder each of the 12 notes gets around each hop, and the sound as a whole in each half of it
    this.push(new Float32Array(LONG)); const T = this.notes.length, o = new Uint8Array(Math.ceil(T / 4) * RISE), gain = 300 / (Math.sqrt(this.power / Math.max(1, this.count)) + 1e-6), L = this.notes.map(m => m.map(v => Math.log1p(gain * v)));
    for (let t = 2; t < T - 2; t++) { const r = new Float32Array(12); for (let i = 0; i < NOTE; i++) r[(LO + i) % 12] += Math.max(0, L[t + 2][i] - L[t - 2][i]); for (let n = 0; n < 12; n++) o[t * 14 + n] = Math.min(255, r[n] * 20); }
    this.sound.forEach((v, i) => { o[(i >> 1) * 14 + 12 + i % 2] = Math.min(255, v * 200); }); return o;
  }
}

// The strongest start of a sound within reach of a time, the nearer the better. Times in seconds.
function attack(rise, t, reach) {
  const half = HOP / SR / 2; let top = 12, at = t;   // fainter ones do not count
  for (let i = Math.max(0, Math.ceil((t - reach) / half)); i <= (t + reach) / half; i++) { const v = (rise[(i >> 1) * 14 + 12 + i % 2] || 0) * Math.exp(-(((i * half - t) / reach) ** 2) * 1.6); if (v > top) { top = v; at = i * half; } }
  return at;
}
const halves = beats => beats.flatMap((b, i) => i ? [(beats[i - 1] + b) / 2, b] : [b]), nearest = (list, t) => list.reduce((p, q) => Math.abs(q - t) < Math.abs(p - t) ? q : p, Infinity);
// Moves the changes in a chart, [{ start, end }] in frames, to the attack they belong to.
export function align(chart, rise, beats = []) {
  const grid = halves(beats);   // after a silence the chord is noticed about .2 s late, so the search goes further back
  for (let i = 1; i < chart.length; i++) {
    const t = chart[i].start * FRAME, b = nearest(grid, t), to = none(chart[i - 1].label) ? attack(rise, t - .16, .2) : Math.abs(b - t) < .12 ? attack(rise, b, .09) : attack(rise, t, .12);
    if (to > chart[i - 1].start * FRAME + .1 && to < chart[i].end * FRAME - .1) chart[i].start = chart[i - 1].end = to / FRAME;
  }
  return chart;
}
// The times in a stretch, in seconds, where its chord is played again: its notes start anew together, well above what the other notes do. The strongest is left out, since a melody can make one note stand out.
// Drums raise all notes alike, so they do not count. AGAIN is strict on purpose: a chord that rings on is less of a bother than one too many.
const AGAIN = 2;
export function again(rise, from, to, label, beats = []) {
  const [r, q] = split(plain(label)), tones = (NOTES[q] || [0]).map(n => (r + n) % 12), hop = HOP / SR, out = [];
  const level = t => {
    let top = 0; for (let j = Math.max(0, Math.round((t - .06) / hop)); j <= (t + .06) / hop; j++) {
      const own = [], rest = []; for (let n = 0; n < 12; n++) (tones.includes(n) ? own : rest).push(rise[j * 14 + n] / 20 || 0);
      own.sort((a, b) => b - a); top = Math.max(top, own[1] + (own[2] ?? 0) - 2 * rest.reduce((a, b) => a + b, 0) / rest.length);
    } return top;
  };
  const spots = beats.length ? beats : Array.from({ length: Math.max(0, Math.floor((to - from) / .12)) }, (_, i) => from + i * .12);
  for (const b of spots) if (b > from + .3 && b < to - .2 && level(b) > AGAIN) { const t = attack(rise, b, .09); if (t > (out.at(-1) ?? from) + .3) out.push(t); }
  return out;
}
