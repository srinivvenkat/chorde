// Chord names, their notes, and how the piano plays them.
export const ROOTS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const NOTES = { '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], m6: [0, 3, 7, 9], 6: [0, 4, 7, 9], m7: [0, 3, 7, 10], 'm(maj7)': [0, 3, 7, 11], maj7: [0, 4, 7, 11], 7: [0, 4, 7, 10], dim7: [0, 3, 6, 9], 'm7♭5': [0, 3, 6, 10], sus2: [0, 2, 7], sus4: [0, 5, 7] };
// 'Cm7' -> [0, 'm7'], and 'C/E' -> [0, '']: bassOf() gives the E
export const plain = l => l.split('/')[0], bassOf = l => ROOTS.indexOf(l.split('/')[1]);
export const split = s => { const l = plain(s), r = ROOTS.filter(x => l.startsWith(x)).sort((a, b) => b.length - a.length)[0]; return r ? [ROOTS.indexOf(r), l.slice(r.length)] : [-1, '']; };
export const none = l => l === 'N' || l === '?';

const above = (pc, low) => low + ((pc - low) % 12 + 12) % 12;   // the note pc at or just above low
export function voicing(label) {   // MIDI notes, lowest first
  const [r, q] = split(label), tones = (NOTES[q] || [0]).map(i => (r + i) % 12); if (r < 0) return [];
  const low = 55;   // a fixed octave for the upper notes keeps them from jumping between chords
  return [above(bassOf(label) < 0 ? r : bassOf(label), 40), ...tones.map(t => above(t, low)).sort((a, b) => a - b)];
}
