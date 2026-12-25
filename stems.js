// Pulls the voice and the bass out of a recording, and turns them into notes and into evidence about the chords. No browser APIs.
// Open-Unmix (Stöter et al., 2019) estimates how much of each frequency belongs to the voice or the bass;
// SwiftF0 (Nieradzik, 2025) follows the pitch of a single line.
import { Resampler } from './engine.js';
export const RATE = 44100;
const N = 4096, HOP = 1024, BINS = N / 2 + 1, CHUNK = 640, EDGE = 48, FRAME = 2048 / 22050;   // chunks of 15 s, with 1 s of context on both sides

const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(2 * Math.PI * i / N)), SIN = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin(2 * Math.PI * i / N));
const WINDOW = Float64Array.from({ length: N }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / N)), BITS = Math.log2(N), REV = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 0; b < BITS; b++) r |= (i >> b & 1) << BITS - 1 - b; return r; });
function fft(re, im, sign) {   // input already in bit-reversed order
  for (let s = 2; s <= N; s *= 2) for (let h = s / 2, st = N / s, i = 0; i < N; i += s) for (let k = 0; k < h; k++) {
    const c = COS[k * st], d = sign * SIN[k * st], a = i + k, b = a + h, x = re[b] * c - im[b] * d, y = re[b] * d + im[b] * c; re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
}
// y: mono sound at 44.1 kHz. models: { voice, bass }, each run(Float32Array 2 x 2049 x T, T) -> the same shape.
export async function separate(y, models, progress = () => { }) {
  const T = 1 + Math.floor(y.length / HOP), at = i => y[i < 0 ? -i : i >= y.length ? 2 * y.length - 2 - i : i] || 0, names = Object.keys(models), out = {}; for (const k of names) out[k] = new Float32Array(y.length + N);
  for (let t0 = 0; t0 < T; t0 += CHUNK) {
    const a = Math.max(0, t0 - EDGE), b = Math.min(T, t0 + CHUNK + EDGE), n = b - a, end = Math.min(T, t0 + CHUNK), Z = [], x = new Float32Array(2 * BINS * n);
    for (let t = a; t < b; t++) {
      const re = new Float64Array(N), im = new Float64Array(N); for (let i = 0; i < N; i++) re[REV[i]] = at(t * HOP - N / 2 + i) * WINDOW[i]; fft(re, im, -1); if (t >= t0 && t < end) Z[t] = [re, im];
      for (let k = 0; k < BINS; k++) x[k * n + t - a] = x[(BINS + k) * n + t - a] = Math.hypot(re[k], im[k]);
    }
    for (const name of names) {
      const e = await models[name](x, n);
      for (let t = t0; t < end; t++) {
        const [zr, zi] = Z[t], re = new Float64Array(N), im = new Float64Array(N);
        for (let k = 0; k < BINS; k++) { const i = k * n + t - a, m = Math.min(1, (e[i] + e[BINS * n + i]) / 2 / Math.max(x[i], 1e-8)), r = zr[k] * m, v = zi[k] * m; re[REV[k]] = r; im[REV[k]] = v; if (k && k < N / 2) { re[REV[N - k]] = r; im[REV[N - k]] = -v; } }
        fft(re, im, 1); const o = out[name]; for (let i = 0; i < N; i++) o[t * HOP + i] += re[i] / N * WINDOW[i] / 1.5;   // 1.5: overlapping squared windows add up to this
      }
      progress((t0 + (end - t0) * (names.indexOf(name) + 1) / names.length) / T);
    }
  }
  for (const k of names) out[k] = out[k].slice(N / 2, N / 2 + y.length); return out;
}

// Pitch of a single line, every 16 ms of what the model hears. speed 2 plays the sound twice as fast, an octave up:
// the model cannot hear below 47 Hz, and follows a bass far better that way. (Slowing it down does the opposite.)
export async function pitch(y, run, lo, hi, speed = 1) {
  const x = Float32Array.from(new Resampler(RATE * speed, 16000).push(y)), step = .016 * speed, midi = [], sure = [], C = 16000 * 30, E = 256 * 40; let top = 1e-6; for (const v of x) top = Math.max(top, Math.abs(v)); for (let i = 0; i < x.length; i++) x[i] *= .8 / top;
  for (let s = 0; s < x.length; s += C) {
    const a = Math.max(0, s - E), r = await run(x.subarray(a, Math.min(x.length, s + C + E)), Math.max(47, lo * speed), Math.min(2093, hi * speed)), i0 = (s - a) / 256;
    for (let i = i0; i < Math.min(r.pitch.length, i0 + C / 256); i++) { midi.push(69 + 12 * Math.log2(r.pitch[i] / speed / 440)); sure.push(r.confidence[i]); }
  }
  return { midi, sure, step };
}
export function loudness(y, step, n) { const o = new Float32Array(n), w = 2048; for (let i = 0; i < n; i++) { const c = Math.round(i * step * RATE); let s = 0; for (let k = Math.max(0, c - w); k < Math.min(y.length, c + w); k++) s += y[k] * y[k]; o[i] = Math.sqrt(s / (2 * w)); } return o; }
const quantile = (a, q) => [...a].sort((x, y) => x - y)[Math.floor(q * (a.length - 1))] || 0;
export function gate(line, y, sure = .5, floor = .08) { const l = loudness(y, line.step, line.midi.length), top = quantile(l, .95) * floor; return line.sure.map((c, i) => c > sure && l[i] > top); }

// Runs of steady pitch become notes: [{ t, end, midi }] in seconds.
export function notes({ midi, step }, on, { shortest = .09 } = {}) {
  const out = []; let cur = null, off = 0, gap = 0; const close = i => { if (cur && (cur.last - cur.i) * step >= shortest) out.push({ t: cur.i * step, end: (cur.last + 1) * step, midi: Math.round(quantile(cur.v, .5)) }); cur = null; };
  for (let i = 0; i < midi.length; i++) {
    if (!on[i]) { if (cur && ++gap * step > .07) close(i); continue; }
    gap = 0; if (!cur) { cur = { i, last: i, v: [midi[i]] }; off = 0; continue; }
    if (Math.abs(midi[i] - quantile(cur.v.slice(-25), .5)) > .7) { if (++off * step >= .045) { const a = i - off + 1; cur.last = a - 1; close(a); cur = { i: a, last: i, v: midi.slice(a, i + 1) }; off = 0; } } else { off = 0; cur.v.push(midi[i]); cur.last = i; }
  }
  close(midi.length); return out.reduce((o, n) => { const p = o.at(-1); if (p && p.midi === n.midi && n.t - p.end < .06) p.end = n.end; else o.push(n); return o; }, []);
}
// Seconds spent on each pitch class around every chord frame.
export function classes({ midi, step }, on, T) { const H = new Float32Array(T * 12); midi.forEach((m, i) => { if (on[i]) H[Math.min(T - 1, Math.round(i * step / FRAME)) * 12 + (Math.round(m) % 12 + 12) % 12] += step; }); return H; }

// How much more often each step above the root is heard with a major or a minor chord than by chance (natural log),
// counted on the 12 songs of RWC Pop used for testing.
const TELLS = {
  bass: [[2, -1.5, -.8, -1.9, .1, -1.2, -2.1, -.1, -2.8, -2.1, -1.1, -.2], [2, -1.7, -.4, .2, -2.8, -1.6, -2.7, .2, -1.8, -2, -.8, -1.4]],
  voice: [[.4, -1, -.1, -1, .2, 0, -.4, 1, -1, .2, -.3, -.2], [.6, -1.1, .1, .9, -1.1, .2, -.6, .6, -1.1, -.9, .1, -.8]],
};
// Chord probabilities from the full sound, the sound without the voice, and the notes of the bass and the melody. labels: [root, quality].
export function combine(full, bare, bassH, voiceH, labels) {
  const C = labels.length, T = Math.min(full.length, bare.length) / C, out = new Float32Array(full.length); out.set(full.subarray(T * C), T * C);
  const near = (H, t, w) => { const h = new Float32Array(12); let s = 0; for (let k = Math.max(0, t - w); k <= Math.min(T - 1, t + w); k++) for (let i = 0; i < 12; i++) { h[i] += H[k * 12 + i]; s += H[k * 12 + i]; } const g = s > 1e-6 ? Math.min(1, s / .12) / s : 0; return h.map(v => v * g); };
  const tell = (h, table, r) => { let s = 0; for (let i = 0; i < 12; i++) s += h[(r + i) % 12] * table[i]; return s; };
  for (let t = 0; t < T; t++) {
    const b = near(bassH, t, 1), v = near(voiceH, t, 2), lp = new Float64Array(C); let heard = 0, top = -1e9; for (let c = 0; c < C; c++) heard += bare[t * C + c]; const w = heard > .5 ? .4 : 0;
    for (let c = 0; c < C; c++) {
      const [r, q] = labels[c], minor = /^(m(?!aj)|dim)/.test(q) ? 1 : 0;
      lp[c] = (1 - w) * Math.log(full[t * C + c] + 1e-3) + w * Math.log(bare[t * C + c] + 1e-3) + (r < 0 ? 0 : .5 * tell(b, TELLS.bass[minor], r) + .5 * tell(v, TELLS.voice[minor], r)); top = Math.max(top, lp[c]);
    }
    let z = 0; for (let c = 0; c < C; c++) z += Math.exp(lp[c] - top); for (let c = 0; c < C; c++) out[t * C + c] = Math.exp(lp[c] - top) / z;
  }
  return out;
}
// The lowest note, when it is clearly a chord note other than the root: C/E. Otherwise null.
export function inversion(bassH, from, to, [r, q]) {
  const h = new Float32Array(12); let s = 0; for (let t = Math.max(0, Math.round(from)); t < Math.min(bassH.length / 12, Math.round(to)); t++) for (let i = 0; i < 12; i++) { h[i] += bassH[t * 12 + i]; s += bassH[t * 12 + i]; }
  const n = h.indexOf(Math.max(...h)), up = (n - r + 12) % 12, long = (to - from) * FRAME;
  return r >= 0 && long >= .6 && s > .3 * long && h[n] / s >= .7 && h[r] / s < .15 && (/^(m(?!aj)|dim)/.test(q) ? [3, 7, 10] : [2, 4, 7, 10, 11]).includes(up) ? n : null;
}
