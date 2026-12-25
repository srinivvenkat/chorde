// Finds beats and bars while the chord worker listens, in a worker of its own so neither holds up the other.
import * as ort from './vendor/onnxruntime/ort.wasm.min.mjs';
import { Resampler } from './engine.js';
import { Mel, Tracker, grid, changeOf, FPS } from './beats.js';

const here = f => new URL(f, import.meta.url).href; let session, rs, mel, tracker, queue = Promise.resolve(), busy = false;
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
    if (m.type === 'start') { rs = new Resampler(m.sampleRate); mel = new Mel(); tracker = new Tracker(run); mel.rows = tracker.rows; }
    if (m.type === 'audio') { mel.push(Float32Array.from(rs.push(m.x))); live(tracker).catch(fail); }
    if (m.type === 'finish') {
      const t = tracker; while (busy) await new Promise(r => setTimeout(r, 30));
      while (t === tracker && await t.step(true)) postMessage({ type: 'left', part: t.end / t.rows.length });
      if (t === tracker) postMessage({ type: 'grid', id: m.id, grid: t.beat.length ? grid({ beat: t.beat, down: t.down }, { change: m.post && changeOf(m.post, m.C) }) : null });
    }
  } catch (e) { fail(e); }
};
const fail = e => postMessage({ type: 'error', message: String(e?.message || e) });
