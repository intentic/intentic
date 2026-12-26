# speech

Dictation, live transcription and spoken replies on this machine, with a voice provider or a model on one of the owner's connections as an option for dictation and replies.

The routes stay in the daemon (`@intentic/sandbox`), which hands this package the cache directory.

## Rules

- Each local engine runs in its own child process. Idle memory is freed, a native crash stays contained, and sherpa-onnx's ONNX Runtime never meets the one OCR loads.
- From source under node, the child starts through `tsx`, which is why it is a dev dependency.
- One speech process serves everyone and does one thing at a time. A person's phrase goes before a listener's.
- A microphone waiting for its name keeps the model loaded for as long as it listens, and its phrases are heard with a bias towards that name.
- A phrase nobody speaks in is answered with no words before a model sees it.
- Every model is pinned by size and sha256 and is never given its final name until the digest matches.
- A provider that fails, or text the daemon says may not leave, falls back to this machine.
- Everything here runs on the CPU. The npm build of sherpa-onnx has no GPU support.

## Key files

- [src/transcribe.ts](src/transcribe.ts): `createSpeech`, status, model fetching and a phrase's words.
- [src/speech-engine.ts](src/speech-engine.ts): the speech process and its queue.
- [src/speech-recognizers.ts](src/speech-recognizers.ts): the models in that process, and how a name is listened for.
- [src/kept-loaded.ts](src/kept-loaded.ts): a model kept in memory, and brought back when its process dies.
- [src/model-process.ts](src/model-process.ts): what it shares with the voice process: starting, idling, dying.
- [src/listen.ts](src/listen.ts): `createListener`, a long stream of sound to transcript segments.
- [src/speech-models.ts](src/speech-models.ts): the pinned models.
- [src/model-store.ts](src/model-store.ts): where each model is, fetching it and removing it.
- [src/voice/voice-model-store.ts](src/voice/voice-model-store.ts): the same for a voice, which arrives as an archive.
- [src/connected-hearing.ts](src/connected-hearing.ts): a phrase written down by a connection.
- [src/voice/voice.ts](src/voice/voice.ts): which voice says a text.

## Commands

```sh
pnpm --filter @intentic/speech test
```
