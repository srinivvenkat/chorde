// Finds the voice, the bass and their notes in a finished recording, then listens to the chords again with that knowledge.
import * as ort from './vendor/onnxruntime/ort.wasm.min.mjs';
import { Engine } from './engine.js';
import { separate, pitch, gate, loudness, notes, classes, combine } from './stems.js';

const here = f => new URL(f, import.meta.url).href;
ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { mjs: here('vendor/onnxruntime/ort-wasm-simd-threaded.mjs'), wasm: here('vendor/onnxruntime/ort-wasm-simd-threaded.wasm') };
const say = (stage, part) => postMessage({ type: 'progress', stage, part }); let got = 0;
async function model(name) {
  const r = await fetch(here(`models/${name}.onnx`)); if (!r.ok) throw new Error(`${name}.onnx: ${r.status}`); const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; got += value.length; say('Getting the models', got / 42e6); }
  const b = new Uint8Array(n); let o = 0; for (const p of parts) { b.set(p, o); o += p.length; } return ort.InferenceSession.create(b, { executionProviders: ['wasm'] });
}
onmessage = async ({ data: { y, post, net, labels } }) => {
  try {
    const mask = s => async (x, n) => { const o = await s.run({ magnitude: new ort.Tensor('float32', x, [1, 2, 2049, n]) }); return Object.values(o)[0].data; };
    const voiceModel = await model('voice'), bassModel = await model('bass'), pitchModel = await model('pitch'), chordModel = await model(net);
    let e = 0; for (const v of y) e += v * v; const g = .12 / (Math.sqrt(e / y.length) + 1e-9); for (let i = 0; i < y.length; i++) y[i] *= g;
    const { voice, bass } = await separate(y, { voice: mask(voiceModel), bass: mask(bassModel) }, p => say('Separating the sound', p));
    say('Reading the notes', 0);
    const one = v => new ort.Tensor('float32', Float32Array.of(v), []), follow = async (x, lo, hi) => { const o = await pitchModel.run({ audio: new ort.Tensor('float32', x, [1, x.length]), fmin: one(lo), fmax: one(hi) }); return { pitch: o.pitch.data, confidence: o.confidence.data }; };
    const T = post.length / labels.length, low = await pitch(bass, follow, 38, 330, 2), lowOn = gate(low, bass); say('Reading the notes', .3);
    const sung = await pitch(voice, follow, 75, 1100), sungOn = gate(sung, voice), lead = await pitch(y, follow, 180, 2000); say('Reading the notes', .9);
    // The melody is the voice where someone sings, and otherwise the clearest high line in the full sound.
    const lv = loudness(voice, sung.step, sung.midi.length), la = loudness(y, sung.step, sung.midi.length), singing = lv.map((v, i) => { let a = 0, b = 0; for (let k = Math.max(0, i - 30); k <= Math.min(lv.length - 1, i + 30); k++) { a += lv[k] ** 2; b += la[k] ** 2; } return a > .04 * b ? 1 : 0; });
    const n = Math.min(sung.midi.length, lead.midi.length), pick = Array.from({ length: n }, (_, i) => singing[i]), line = { step: sung.step, midi: pick.map((s, i) => s ? sung.midi[i] : lead.midi[i]) }, on = pick.map((s, i) => s ? sungOn[i] : lead.sure[i] > .6);
    const melody = notes(line, on).map(m => ({ ...m, sung: !!pick[Math.min(n - 1, Math.round((m.t + m.end) / 2 / line.step))] })), bassH = classes(low, lowOn, T), voiceH = classes(sung, sungOn.map((v, i) => v && singing[i]), T);
    say('Listening to the chords again', 0);
    const bare = Float32Array.from(y, (v, i) => v - voice[i]), engine = new Engine({ sampleRate: 44100, net, run: async x => (await chordModel.run({ x: new ort.Tensor('float32', x, [1, 108, 144]) })).p.data });
    const again = await engine.whole(bare, 44100), better = combine(post, again, bassH, voiceH, labels), bassNotes = notes(low, lowOn, { shortest: .06 });
    postMessage({ type: 'done', voice, bass, melody, bassNotes, bassH, post: better }, [voice.buffer, bass.buffer, bassH.buffer, better.buffer]);
  } catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
};
