// Runs the engine off the main thread, so the screen stays smooth.
import * as ort from './vendor/onnxruntime/ort.wasm.min.mjs';
import { Engine } from './engine.js';

const sessions = {}; let wasm, engine, queue = [], busy = false, gen = 0;
const here = f => new URL(f, import.meta.url).href;

async function get(file) {
  const r = await fetch(here(file)); if (!r.ok) throw new Error(`${file}: ${r.status}`);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; postMessage({ type: 'progress', file, bytes: n }); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function session(net) {
  if (!wasm) {
    wasm = await get('vendor/onnxruntime/ort-wasm-simd-threaded.wasm');
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmBinary = wasm; ort.env.wasm.wasmPaths = { mjs: here('vendor/onnxruntime/ort-wasm-simd-threaded.mjs') };
  }
  return sessions[net] ||= await ort.InferenceSession.create(await get(`models/${net}.onnx`), { executionProviders: ['wasm'] });
}
async function pump() {
  if (busy || !engine) return; busy = true;
  while (queue.length) {
    const q = queue; queue = []; const g = gen, n = q.reduce((s, x) => s + x.length, 0), x = new Float32Array(n); let o = 0;
    for (const p of q) { x.set(p, o); o += p.length; }
    const t0 = performance.now(), u = await engine.push(x);
    if (u && g === gen) postMessage({ type: 'update', ms: performance.now() - t0, ...u });
  }
  busy = false;
}
onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') { await session(m.net); postMessage({ type: 'loaded', net: m.net }); }
    if (m.type === 'start') {
      const s = await session(m.net); gen++; queue = [];
      engine = new Engine({ sampleRate: m.sampleRate, net: m.net, stay: m.stay, run: async x => (await s.run({ x: new ort.Tensor('float32', x, [1, 108, 144]) })).p.data });
      postMessage({ type: 'started', labels: engine.labels });
    }
    if (m.type === 'audio') { queue.push(m.x); pump(); }
    if (m.type === 'stay' && engine) engine.stay = m.stay;
    if (m.type === 'stop') { while (busy || queue.length) await new Promise(r => setTimeout(r, 20)); const P = engine?.posteriors(), low = engine?.lows(); postMessage({ type: 'stopped', post: P, low }, P ? [P.buffer, low.buffer] : []); }
    if (m.type === 'again') {   // the same sound a few semitones higher or lower, by calling its sample rate something else; the answers are moved back
      const s = await session(m.net), heard = [];
      for (const k of m.shifts) {
        const e = new Engine({ sampleRate: m.rate * 2 ** (k / 12), net: m.net, run: async x => (await s.run({ x: new ort.Tensor('float32', x, [1, 108, 144]) })).p.data }), p = await e.whole(m.x, m.rate * 2 ** (k / 12)), C = e.C, Q = C === 25 ? 2 : 14, post = new Float32Array(p.length);
        for (let i = 0; i < p.length; i += C) for (let c = 0; c < C; c++) post[i + c] = p[i + (c < 12 * Q ? (c + (k + 12) * Q) % (12 * Q) : c)];
        heard.push({ k, post });
      }
      postMessage({ type: 'again', heard }, heard.map(h => h.post.buffer));
    }
  } catch (e) { busy = false; postMessage({ type: 'error', message: String(e?.message || e) }); }
};
