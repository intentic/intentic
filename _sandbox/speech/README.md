# speech

Hears and speaks on this machine: dictation by Parakeet and Whisper, long streams of a computer's sound transcribed segment by segment, replies read aloud by Kokoro and Piper or the owner's own voice provider, each local engine in a child process of its own.

```mermaid
flowchart LR
    routes["Daemon routes<br/>speech.routes.ts · voice.routes.ts"] --> transcribe["transcribe.ts<br/>createSpeech"]
    broker["Daemon audio broker"] --> listen["listen.ts<br/>createListener"]
    listen --> transcribe
    routes --> voice["voice/voice.ts<br/>createVoice"]
    transcribe --> sworker["speech-worker.ts<br/>recognizers · VAD streams · speaker embeddings"]
    voice --> vworker["voice/voice-worker.ts<br/>sherpa-onnx synthesizer"]
    voice --> cloud["voice/cloud-voices.ts<br/>ElevenLabs · Cartesia · Deepgram"]
    baked[("/opt/speech-models<br/>speech image pack")] -.-> transcribe
    cache[("workspace cache<br/>fetched, digest-checked")] -.-> transcribe
    cache -.-> voice
```

- Each local engine runs in a process forked from the file beside it (`speech-worker.ts`, `voice/voice-worker.ts`), so a
  loaded model's memory goes back to the box when it idles, sherpa-onnx's ONNX Runtime never shares an address space
  with the one OCR loads, and a native crash takes down only that process. From source under node the fork goes
  through `tsx`, which is why it is a dev dependency here; bun and the built `dist/` need nothing.
- Dictation hears 25 European languages with Parakeet, baked into the standard image by the `speech` pack, and the rest
  with Whisper, fetched the first time one is spoken. Speaking picks a voice from the text's own language: the owner's
  pick, else their provider where it speaks the language, else Kokoro or a Piper voice fetched on first use.
- Listening (`createListener`, `@intentic/speech/listen`) takes a long stream of 16 kHz samples, each chunk with the wall
  time at the computer of its first sample, and ticks while nothing plays. Silero VAD, baked beside Parakeet, runs in the
  speech process per stream and says where speech is; the listener holds the sound, cuts a segment at a half-second
  pause or at the quietest point before 25 s, and tells running guesses while one goes on and a final per segment, timed
  by the computer's clock. It never holds more than about 30 s behind: past that the oldest unheard sound is dropped and
  told as a recoverable overrun. With `diarize`, each final segment's voice (3D-Speaker CAM++, fetched on first use) is
  grouped into `S1`, `S2`… by cosine similarity, a threshold tuned on real recordings (`speakers.ts`).
- One speech process serves dictation and every listener, and does one thing at a time: a person's phrase is sent at
  once, a listener's waits until no phrase is in hand and goes one at a time (`speech-engine.ts`). An open listener keeps
  the process from idling out.
- Every model is pinned by size and sha256 (`speech-models.ts`, `voice/voice-models.ts`) and fetched into the cache
  directory the caller names, resumed after an interruption and never given its final name until its digest matches.
- The HTTP and socket routes, and the `spoken-reply` model job, stay in the daemon ([`@intentic/sandbox`](../sandbox)),
  which builds both engines in its composition and hands them the workspace's cache directory.
- `scripts/fetch-speech-models.mjs` fetches the baked models for the image build
  (`_tools/scripts/image/prepare-image-trees.sh`), importing the pins rather than repeating them. Parakeet and the VAD
  are separate image layers, so adding the VAD left Parakeet's 640 MiB layer the same bytes.
- Everything runs on the CPU. (2026-12-01: a GPU route was looked for and not taken. The npm build of sherpa-onnx-node is
  CPU-only, k2-fsa's CUDA builds are C libraries the addon could only be pointed at unofficially, and the image carries
  no CUDA runtime or cuDNN for ONNX Runtime's CUDA provider; Parakeet already hears at about 30x real time on two cores.)

(2026-10-16: this was the engine half of `src/speech/` inside the daemon until it became its own package. The daemon's
path helper and its `opt` spread helper were the only things it reached back for: the cache directory is now passed
in, and the few optional fields are added in statements.)

## Key files

- [src/transcribe.ts](src/transcribe.ts) — `createSpeech`: status, model fetching and a phrase's words.
- [src/speech-engine.ts](src/speech-engine.ts) — the speech process: forked on first use, a person's phrase first, stopped when idle.
- [src/speech-models.ts](src/speech-models.ts) — the recognizers, the VAD and the speaker model, pinned by revision and digest.
- [src/voice/voice.ts](src/voice/voice.ts) — `createVoice`: which voice says a text, and its audio a sentence at a time.
- [src/listen.ts](src/listen.ts) — `createListener`: a long stream of sound to transcript segments, cut by the VAD.
- [src/voice/cloud-voices.ts](src/voice/cloud-voices.ts) — the providers the owner can speak through instead.

## Commands

```sh
pnpm --filter @intentic/speech test
```
