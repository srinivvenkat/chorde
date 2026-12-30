// Finds beats and bars while the chord worker listens, in a worker of its own so neither holds up the other.
import * as ort from './vendor/onnxruntime/ort.wasm.min.mjs';
import { Resampler } from './engine.js';
import { Mel, Tracker, grid, changeOf, FPS } from './beats.js';
import { Attacks } from './align.js';

const here = f => new URL(f, import.meta.url).href; let session, rs, mel, tracker, attacks, queue = Promise.resolve(), busy = false;
async function load() {
  ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { mjs: here('vendor/onnxruntime/ort-wasm-simd-threaded.mjs'), wasm: here('vendor/onnxruntime/ort-wasm-simd-threaded.wasm') };
  return ort.InferenceSession.create(here('models/beats.onnx'), { executionProviders: ['wasm'] });
}
async function run(x, n) { const o = await (await (session ||= load())).run({ input_spectrogram: new ort.Tensor('float32', x, [1, n, 128]) }); return { beat: o.beat.data, downbeat: o.downbeat.data }; }
async function live(t) {   // one stretch at a time, and a reading from the last 40 s
  if (busy) return; busy = true;
  try { while (t === tracker && await t.step(false)) { const a = Math.max(0, t.end - 40 * FPS), g = grid({ beat: t.beat.slice(a), down: t.down.slice(a) }); if (g) g.beats = g.beats.map(b => b + a / FPS); if (t === tracker) postMessage({ type: 'live', grid: g }); } } finally { busy = false; }
}
onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') { await (session ||= load()); postMessage({ type: 'loaded' }); }
    if (m.type === 'start') { rs = new Resampler(m.sampleRate); mel = new Mel(); tracker = new Tracker(run); mel.rows = tracker.rows; attacks = new Attacks(); }
    if (m.type === 'audio') { const x = Float32Array.from(rs.push(m.x)); mel.push(x); attacks.push(x); live(tracker).catch(fail); }
    if (m.type === 'finish') {
      const t = tracker; while (busy) await new Promise(r => setTimeout(r, 30));
      while (t === tracker && await t.step(true)) postMessage({ type: 'left', part: t.end / t.rows.length });
      if (t === tracker) postMessage({ type: 'grid', id: m.id, rise: attacks.rise(), grid: t.beat.length ? grid({ beat: t.beat, down: t.down }, { change: m.post && changeOf(m.post, m.C) }) : null });
    }
    if (m.type === 'rise') {   // a song that was opened: all of its sound at once
      const r = new Resampler(m.sampleRate), a = new Attacks(); for (let i = 0; i < m.x.length; i += 8192) a.push(Float32Array.from(r.push(m.x.subarray(i, i + 8192)))); postMessage({ type: 'rise', rise: a.rise() });
    }
  } catch (e) { fail(e); }
};
const fail = e => postMessage({ type: 'error', message: String(e?.message || e) });
