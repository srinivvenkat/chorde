// Plays chords on a sampled piano. Works in a live or an offline audio context.
import { voicing } from './chords.js';

const FILES = { Ds2: 39, Fs2: 42, A2: 45, C3: 48, Ds3: 51, Fs3: 54, A3: 57, C4: 60, Ds4: 63, Fs4: 66, A4: 69, C5: 72, Ds5: 75 };
const LOUD = 1.28, FADE = .25;   // loudness, seconds of fade out
export async function loadPiano(ctx, base = document.baseURI) {
  return Promise.all(Object.entries(FILES).map(async ([n, midi]) => {
    const r = await fetch(new URL(`sounds/piano-${n}.mp3`, base)); if (!r.ok) throw new Error(`sound ${n}: ${r.status}`);
    return { midi, buffer: await ctx.decodeAudioData(await r.arrayBuffer()) };
  }));
}
// segments: [{ t, end, label, again }] in seconds -> one entry for each time the piano plays: when the chord comes in, and when the song itself plays it again
export function strikes(segments) {
  return segments.flatMap(({ t, end, label, again = [] }) => [t, ...again].map((at, i, all) => ({ t: at, dur: (all[i + 1] ?? end) - at, label })));
}
export function strike(ctx, out, samples, label, when, dur) {   // plays one chord. Returns a function that silences them early
  const nodes = voicing(label).map(note => {
    const s = samples.reduce((a, b) => Math.abs(b.midi - note) < Math.abs(a.midi - note) ? b : a), src = ctx.createBufferSource(), g = ctx.createGain();
    const end = when + Math.max(dur, .05);
    src.buffer = s.buffer; src.playbackRate.value = 2 ** ((note - s.midi) / 12);
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(LOUD, when + .002); g.gain.setValueAtTime(LOUD, end); g.gain.linearRampToValueAtTime(0, end + FADE);
    src.connect(g).connect(out); src.start(when); src.stop(end + FADE + .02); return { src, g };
  });
  return () => { const t = ctx.currentTime; for (const { src, g } of nodes) { g.gain.cancelScheduledValues(t); g.gain.setTargetAtTime(0, t, .015); src.stop(t + .1); } };
}
export function click(ctx, out, when, first) {   // metronome: higher and louder on the first beat of a bar
  const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = first ? 1760 : 1175; g.gain.setValueAtTime(first ? .5 : .28, when); g.gain.exponentialRampToValueAtTime(.001, when + .05);
  o.connect(g).connect(out); o.start(when); o.stop(when + .06); return () => o.stop();
}
