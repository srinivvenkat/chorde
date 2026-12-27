// The note under a chord, when it is another one than the root: C/E. No browser APIs.
// Works from the low end of the sound picture the chord model already gets, so nothing more has to be downloaded.
import { split } from './chords.js';
export const LOW = 36;   // semitones kept for each frame, from C1 (33 Hz) up
const FROM = 4, CLEAR = .95, SHORTEST = 6;   // lowest note of a bass guitar (E1); how sure to be before a bass note is shown; frames
const MOVE = 9;   // what a change of bass under a held chord costs
const LASTS = 2, BRIEF = 11;   // a bass note counts from two beats on, or a second where no beat is known (in frames)

// 144 constant-Q loudnesses, two to a semitone -> 36 bytes, about .7 dB a step
export function lowEnd(mag) { const o = new Uint8Array(LOW); for (let i = 0; i < LOW; i++) o[i] = Math.max(0, Math.min(255, Math.round((Math.log(Math.max(mag[2 * i], mag[2 * i + 1]) + 1e-6) + 14) * 13))); return o; }

// Fitted on 110 synthetic songs only (progressions from McGill Billboard, CC0), with MOVE chosen on 50 more, clean and through a simulated speaker and room.
// HEARD: loudness of a note in its three octaves over the whole chord, the same over the chord's first half second, and how far it stands out from its neighbours.
// USUAL: how likely each step above the root is as the bass, before listening, under a minor and a major chord.
const HEARD = [.618, .664, .296, .364, 1.266, 1.021, 1.769];
const USUAL = [[1.895, -.092, -.344, -.153, -.162, .508, -.685, .191, -.101, -.313, .075, -.817], [2.396, -.198, .195, -1.007, -.305, .982, -.867, -.23, -.23, -.007, .051, -.782]];

function picture(low, a, b) {   // average loudness of each semitone, compared with the others
  const v = new Float64Array(LOW); for (let t = a; t < b; t++) for (let i = 0; i < LOW; i++) v[i] += Math.exp(low[t * LOW + i] / 13 - 14) / (b - a);
  let m = 0; for (let i = 0; i < LOW; i++) m += v[i] = Math.log(v[i] + 1e-6); return v.map(x => x - m / LOW);
}
// How well each of the 12 notes fits as the bass of a stretch, as log probabilities.
function weigh(low, a, b, [r, q]) {
  const all = picture(low, a, b), first = picture(low, a, Math.min(b, a + 5)), usual = USUAL[/^(m(?!aj)|dim)/.test(q) ? 0 : 1], p = new Float64Array(12);
  for (let n = 0; n < 12; n++) {
    let out = -Infinity; for (let i = n < FROM ? n + 12 : n; i < FROM + 24; i += 12) out = Math.max(out, all[i] - Math.max(i > FROM ? all[i - 1] : -9, i < FROM + 23 ? all[i + 1] : -9));
    const at = [n < FROM ? n + 12 : n, n + 12, n + 24], f = [...at.map(i => all[i]), ...at.map(i => first[i]), out]; p[n] = usual[(n - r + 12) % 12] + f.reduce((s, v, i) => s + v * HEARD[i], 0);
  }
  const top = Math.max(...p), z = Math.log(p.reduce((s, v) => s + Math.exp(v - top), 0)) + top; return p.map(v => v - z);
}
// low: rows from lowEnd; from, to: frames; beats: frames where the bass may move under a held chord.
// Returns the chord in one or more parts, [{ start, end, bass }]: bass is 0 to 11, or -1 when it is the root or not clear.
export function basses(low, from, to, label, beats = [], { move = MOVE, clear = CLEAR, lasts = LASTS, fifth = true } = {}) {
  const T = low.length / LOW, chord = split(label), whole = [{ start: from, end: to, bass: -1 }], at = x => Math.max(0, Math.min(T, Math.round(x))); if (chord[0] < 0 || at(to) - at(from) < SHORTEST) return whole;
  const cuts = [from, ...beats.filter(b => b > from + 3 && b < to - 3), to], parts = [];
  let d = new Float64Array(12), back = [];   // the best run of bass notes, one for each beat, when every move costs something
  for (let i = 0; i + 1 < cuts.length; i++) {
    const w = weigh(low, at(cuts[i]), Math.max(at(cuts[i]) + 1, at(cuts[i + 1])), chord), top = d.indexOf(Math.max(...d)), b = new Int8Array(12);
    d = d.map((v, n) => { const go = i ? d[top] - move : -Infinity; b[n] = v >= go ? n : top; return Math.max(v, go) + w[n]; }); back.push(b);
  }
  for (let i = back.length - 1, n = d.indexOf(Math.max(...d)); i >= 0; i--) { if (parts[0]?.n === n) parts[0].start = cuts[i]; else parts.unshift({ start: cuts[i], end: cuts[i + 1], n }); n = back[i][n]; }
  const out = [], count = (a, b) => beats.filter(x => x > a - 1 && x < b - 1).length;
  for (const p of parts) {   // each part on its own must be clear, and long enough not to be a passing note. The fifth hardly changes a chord, so it has to stay under all of it
    const a = at(p.start), b = at(p.end), held = beats.length ? count(p.start, p.end) >= lasts : b - a >= BRIEF * lasts / 2, w = b - a < SHORTEST || !held ? null : weigh(low, a, b, chord), n = w ? w.indexOf(Math.max(...w)) : -1;
    const bass = w && n !== chord[0] && Math.exp(w[n]) > clear && !(fifth && parts.length > 1 && (n - chord[0] + 12) % 12 === 7) ? n : -1;
    if (out.at(-1)?.bass === bass) out.at(-1).end = p.end; else out.push({ start: p.start, end: p.end, bass });
  }
  return out;
}
