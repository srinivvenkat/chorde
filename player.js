// Plays chords with sampled instruments. Works in a live or an offline audio context.
import { voicing } from './chords.js';

const FILES = { C2: 36, E2: 40, Ab2: 44, C3: 48, E3: 52, Ab3: 56, C4: 60, E4: 64, Ab4: 68, C5: 72, E5: 76 };
const LOW = { E1: 28, Ab1: 32, C2: 36, E2: 40, Ab2: 44, C3: 48, E3: 52, Ab3: 56 };
const HOW = {   // loudness, seconds between notes of one strum, fade in, fade out, longest time before playing again
  piano: { gain: 3.2, strum: 0, attack: .002, release: .16, hold: 2.4 },
  guitar: { gain: 2.4, strum: .014, attack: .002, release: .12, hold: 2.2 },
  strings: { gain: 2.6, strum: 0, attack: .1, release: .3, hold: 2.6 },
  bass: { gain: 2.4, strum: 0, attack: .002, release: .06 },   // single notes only
};
export async function loadInstrument(ctx, name, base = document.baseURI) {
  return Promise.all(Object.entries(name === 'bass' ? LOW : FILES).map(async ([n, midi]) => {
    const r = await fetch(new URL(`sounds/${name}-${n}.mp3`, base)); if (!r.ok) throw new Error(`sound ${name}-${n}: ${r.status}`);
    return { midi, buffer: await ctx.decodeAudioData(await r.arrayBuffer()) };
  }));
}
// segments: [{ t, end, label }] in seconds -> one entry for each time the instrument plays
export function strikes(segments, name) {
  return segments.flatMap(({ t, end, label }) => {
    const n = Math.ceil((end - t) / HOW[name].hold), d = (end - t) / n;
    return Array.from({ length: n }, (_, i) => ({ t: t + i * d, dur: d, label }));
  });
}
export const strike = (ctx, out, samples, name, label, when, dur) => sound(ctx, out, samples, name, voicing(label, name), when, dur);
export function sound(ctx, out, samples, name, notes, when, dur) {   // MIDI notes, together. Returns a function that silences them early
  const h = HOW[name], nodes = notes.map((note, i) => {
    const s = samples.reduce((a, b) => Math.abs(b.midi - note) < Math.abs(a.midi - note) ? b : a), src = ctx.createBufferSource(), g = ctx.createGain();
    const t = when + i * h.strum, end = Math.max(when + dur, t + .05);
    src.buffer = s.buffer; src.playbackRate.value = 2 ** ((note - s.midi) / 12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(h.gain, t + Math.min(h.attack, (end - t) / 2)); g.gain.setValueAtTime(h.gain, end); g.gain.linearRampToValueAtTime(0, end + h.release);
    src.connect(g).connect(out); src.start(t); src.stop(end + h.release + .02); return { src, g };
  });
  return () => { const t = ctx.currentTime; for (const { src, g } of nodes) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, .015); src.stop(t + .1); } };
}
export function click(ctx, out, when, first) {   // metronome: higher and louder on the first beat of a bar
  const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = first ? 1760 : 1175; g.gain.setValueAtTime(first ? .5 : .28, when); g.gain.exponentialRampToValueAtTime(.001, when + .05);
  o.connect(g).connect(out); o.start(when); o.stop(when + .06); return () => o.stop();
}
