# chorde

Hears the chords in a song playing nearby and writes them down as it goes. It runs in the browser, and the sound never leaves the device.

**Open it: https://srinivvenkat.github.io/chorde/**

- Live chord from the microphone, a recording or a built-in demo
- Chord chart that can be corrected, copied bar by bar or saved as CSV
- Tempo, time signature, key and mode, with bar lines over the sound wave
- Advanced, off by default: melody and bass line pulled out of the recording, shown as notes around the chords, each with its own switch and volume. They also refine the chords and show inverted ones such as C/E
- Playback of the recording and the detected chords (piano, guitar or strings), each with its own volume, and a metronome

## Run it locally

No build step. Serve the folder and open it on `localhost`, for example `python3 -m http.server`. The microphone needs `localhost` or https.

## Files

| File | What it does |
|---|---|
| `index.html`, `app.js` | Screen, microphone, chart, playback controls |
| `worker.js`, `engine.js` | Sound to chord labels. `engine.js` uses no browser APIs, so it can be ported |
| `beat-worker.js`, `beats.js` | Beats, bars, key, and settling the chart with them |
| `stem-worker.js`, `stems.js` | Melody and bass: separation, notes, and what they say about the chords |
| `chords.js`, `player.js` | Chord notes and voicings, sampled playback |
| `models/`, `sounds/`, `vendor/` | Models, instrument samples, ONNX Runtime |
| `tools/` | Scripts that converted the models to ONNX |

## Credits

- Chord model: [BTC](https://github.com/jayg996/BTC-ISMIR19) (Park et al., ISMIR 2019), MIT. Converted to ONNX from [these weights](https://huggingface.co/puar-playground/btc-chord), half precision.
- Beat model: [Beat This!](https://github.com/CPJKU/beat_this) small0 (Foscarin et al., ISMIR 2024), MIT. From [this ONNX export](https://huggingface.co/jenila-ai/beat-this-small0-onnx), half precision.
- Voice and bass separation: [Open-Unmix](https://github.com/sigsep/open-unmix-pytorch) UMX-HQ (Stöter et al., JOSS 2019), MIT. Half precision.
- Pitch model: [SwiftF0](https://github.com/lars76/swift-f0) (Nieradzik, 2025), MIT.
- Instrument samples: FluidR3 by Frank Wen, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/us/), from [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts).
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.20.1, MIT.
