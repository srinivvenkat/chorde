# chorde

Hears the chords in a song playing nearby and writes them down as it goes. It runs in the browser, and the sound never leaves the device.

**Open it: https://srinivvenkat.github.io/chorde/**

- Live chord from the microphone, another browser tab (Chrome, Edge or Opera on a computer), a recording or a built-in demo
- Chord chart that can be corrected, or copied bar by bar
- Slash chords such as C/E, shown where another bass note than the root is clear and stays for two beats or more; this can be turned off
- Tempo, time signature, key and mode, with bar lines over the sound wave
- Playback of the recording and the detected chords (on a piano), each with its own volume, and a metronome
- Wrong chord? Mark it, or any stretch, and the engine listens again a few semitones up and down, with the wrong chord ruled out
- Songs saved as `name.crda` (the recording as it was heard, as Ogg Opus) and `name.crd` (JSON: chords, beats, key, edits and what the engine heard), to go on later
- Editing a recording: trim the ends, split it into sections at bar lines, slide or remove them. Gaps stay silent while the beat runs on

## Android app

The [Android app](https://github.com/srinivvenkat/chorde/releases/latest/download/chorde.apk) (18 MB, Android 10 or later) can also listen to another app on the phone, such as YouTube, with no microphone involved. Android asks for permission each time, using its screen recording prompt; only the sound is used, never the picture. Some apps, such as Spotify, do not allow it. The app has no internet permission.

## Run it locally

No build step. Serve the folder and open it on `localhost`, for example `python3 -m http.server`. The microphone needs `localhost` or https.

## Files

| File | What it does |
|---|---|
| `index.html`, `app.js` | Screen, microphone, chart, playback controls |
| `worker.js`, `engine.js` | Sound to chord labels. `engine.js` uses no browser APIs, so it can be ported |
| `beat-worker.js`, `beats.js` | Beats, bars, key, and settling the chart with them |
| `align.js` | When notes start: moves each chord to where it is played, and finds where it is played again |
| `bass.js` | The bass note under each chord, from the engine's own low notes |
| `opus.js` | Compressing a recording into an Ogg Opus file |
| `chords.js`, `player.js` | Chord notes and voicings, sampled playback |
| `models/`, `sounds/`, `fonts/`, `vendor/` | Models, instrument samples, typeface, ONNX Runtime |
| `tools/` | Scripts that converted the models to ONNX |

## License

Chorde's own code and artwork are under the [MIT License](LICENSE). The parts listed under Credits belong to their authors and keep their own licenses, with the notices in `models/`, `sounds/`, `fonts/` and `vendor/`. The MIT License here does not replace them, and does not cover the Android app, whose source is not in this repository.

## Credits

- Chord model: [BTC](https://github.com/jayg996/BTC-ISMIR19) (Park et al., ISMIR 2019), MIT. Converted to ONNX from [these weights](https://huggingface.co/puar-playground/btc-chord), half precision.
- Beat model: [Beat This!](https://github.com/CPJKU/beat_this) small0 (Foscarin et al., ISMIR 2024), MIT. From [this ONNX export](https://huggingface.co/jenila-ai/beat-this-small0-onnx), half precision.
- Piano: Salamander Grand Piano V3 by Alexander Holm, a Yamaha C5, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), from [sfzinstruments](https://github.com/sfzinstruments/SalamanderGrandPiano). Shortened and converted; the changes are listed in `sounds/LICENSE.txt`.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.20.1, MIT.
- Typeface: [Familjen Grotesk](https://github.com/Familjen-Sthlm/Familjen-Grotesk), SIL Open Font License 1.1.
