// Keeps a recording small: Opus in an Ogg file, encoded by the browser itself. Any music player that knows Opus can play it.
const RATE = 48000, BITS = 64000, STEP = 960;   // samples and bits a second; samples in a packet

export async function pack(buffer) {   // an AudioBuffer with one channel -> Uint8Array
  if (!globalThis.AudioEncoder) throw new Error('this browser cannot compress sound');
  let x = buffer.getChannelData(0); if (buffer.sampleRate !== RATE) { const c = new OfflineAudioContext(1, Math.ceil(buffer.duration * RATE), RATE), s = c.createBufferSource(); s.buffer = buffer; s.connect(c.destination); s.start(); x = (await c.startRendering()).getChannelData(0); }
  const packets = []; let head, wrong; const e = new AudioEncoder({ error: x => wrong = x, output: (c, m) => { head ||= m?.decoderConfig?.description; const b = new Uint8Array(c.byteLength); c.copyTo(b); packets.push(b); } });
  e.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: BITS });
  const lead = STEP * 4;   // silence at the end, so that the last packets come out whole
  for (let i = 0; i < x.length + lead && !wrong; i += RATE) {
    const d = new Float32Array(RATE); d.set(x.subarray(i, i + RATE)); const a = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfChannels: 1, numberOfFrames: RATE, timestamp: i / RATE * 1e6, data: d }); e.encode(a); a.close();
    while (e.encodeQueueSize > 20) await new Promise(r => setTimeout(r, 5));
  }
  if (!wrong) await e.flush(); if (wrong) throw wrong; e.close();
  const h = new Uint8Array(19); h.set([...'OpusHead'].map(c => c.charCodeAt(0))); h.set([1, 1, 56, 1], 8); new DataView(h.buffer).setUint32(12, RATE, true);   // 312 samples of run-up, which players leave out
  if (head) h.set(new Uint8Array(head.buffer || head, head.byteOffset || 0, Math.min(19, head.byteLength))); return ogg(h, packets, x.length);
}
export async function unpack(bytes) {   // ArrayBuffer -> AudioBuffer with one channel
  const d = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes); if (d.numberOfChannels === 1) return d; const o = new AudioBuffer({ length: d.length, sampleRate: d.sampleRate }); o.copyToChannel(d.getChannelData(0), 0); return o;
}

const CRC = Uint32Array.from({ length: 256 }, (_, i) => { let r = i << 24; for (let k = 0; k < 8; k++) r = r < 0 ? r << 1 ^ 0x04c11db7 : r << 1; return r; });
function ogg(head, packets, length) {   // see RFC 3533 and RFC 7845
  const out = [], skip = head[10] | head[11] << 8, end = skip + length, text = new Uint8Array(22); text.set([...'OpusTags'].map(c => c.charCodeAt(0))); text[8] = 6; text.set([...'Chorde'].map(c => c.charCodeAt(0)), 12);
  const page = (list, at, flags) => {
    const laces = list.flatMap(p => [...Array(Math.floor(p.length / 255)).fill(255), p.length % 255]), size = list.reduce((n, p) => n + p.length, 0), b = new Uint8Array(27 + laces.length + size), v = new DataView(b.buffer);
    b.set([79, 103, 103, 83, 0, flags]); v.setBigUint64(6, BigInt(at), true); v.setUint32(14, 1, true); v.setUint32(18, out.length, true); b[26] = laces.length; b.set(laces, 27); let o = 27 + laces.length; for (const p of list) { b.set(p, o); o += p.length; }
    let c = 0; for (const x of b) c = c << 8 ^ CRC[c >>> 24 ^ x]; v.setUint32(22, c >>> 0, true); out.push(b);
  };
  page([head], 0, 2); page([text], 0, 0); const n = Math.min(packets.length, Math.ceil(end / STEP));
  for (let i = 0; i < n; i += 50) page(packets.slice(i, Math.min(n, i + 50)), Math.min(end, Math.min(n, i + 50) * STEP), i + 50 >= n ? 4 : 0);   // a second on each page; the last one says where the sound ends
  const all = new Uint8Array(out.reduce((t, b) => t + b.length, 0)); let o = 0; for (const b of out) { all.set(b, o); o += b.length; } return all;
}
