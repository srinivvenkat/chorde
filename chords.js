// Chord names, their notes, and how each instrument plays them.
export const ROOTS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const NOTES = { '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], m6: [0, 3, 7, 9], 6: [0, 4, 7, 9], m7: [0, 3, 7, 10], 'm(maj7)': [0, 3, 7, 11], maj7: [0, 4, 7, 11], 7: [0, 4, 7, 10], dim7: [0, 3, 6, 9], 'm7♭5': [0, 3, 6, 10], sus2: [0, 2, 7], sus4: [0, 5, 7] };
// 'Cm7/G' -> [0, 'm7']; the note after the slash is the lowest one
export const split = l => { l = l.split('/')[0]; const r = ROOTS.filter(x => l.startsWith(x)).sort((a, b) => b.length - a.length)[0]; return r ? [ROOTS.indexOf(r), l.slice(r.length)] : [-1, '']; };
export const slash = l => ROOTS.indexOf(l.split('/')[1]);
export const none = l => l === 'N' || l === '?';

const above = (pc, low) => low + ((pc - low) % 12 + 12) % 12;   // the note pc at or just above low
function guitar(root, tones) {   // lowest root within four frets, then the lowest chord note on each higher string
  const strings = [40, 45, 50, 55, 59, 64], base = strings.findIndex((s, i) => i < 3 && above(root, s) - s <= 4);
  const out = strings.slice(base).map((s, i) => i ? Math.min(...tones.map(t => above(t, s))) : above(root, s));
  for (const t of tones) if (!out.some(n => n % 12 === t)) {   // a chord note was left out: swap it in for a doubled one
    const i = out.findLastIndex((n, k) => k && out.filter(m => m % 12 === n % 12).length > 1); if (i > 0) out[i] = above(t, strings[base + i]);
  }
  return out;
}
export function voicing(label, instrument) {   // MIDI notes, lowest first
  const [r, q] = split(label), tones = (NOTES[q] || [0]).map(i => (r + i) % 12), bass = slash(label); if (r < 0) return [];
  if (instrument === 'guitar') return bass < 0 ? guitar(r, tones) : [above(bass, 40), ...guitar(r, tones).filter(n => n > above(bass, 40) + 2)];
  const low = instrument === 'strings' ? 57 : 55;   // a fixed octave for the upper notes keeps them from jumping between chords
  return [above(bass < 0 ? r : bass, 40), ...tones.map(t => above(t, low)).sort((a, b) => a - b)];
}
