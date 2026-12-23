# speech

Dictation, live transcription and spoken replies on this machine, with the owner's voice provider as an option for replies.

The routes stay in the daemon (`@intentic/sandbox`), which hands this package the cache directory.

## Rules

- Each local engine runs in its own child process. Idle memory is freed, a native crash stays contained, and sherpa-onnx's ONNX Runtime never meets the one OCR loads.
- From source under node, the child starts through `tsx`, which is why it is a dev dependency.
- One speech process serves everyone and does one thing at a time. A person's phrase goes before a listener's.
- Every model is pinned by size and sha256 and is never given its final name until the digest matches.
- Everything runs on the CPU. The npm build of sherpa-onnx has no GPU support.

## Key files

- [src/transcribe.ts](src/transcribe.ts): `createSpeech`, status, model fetching and a phrase's words.
- [src/speech-engine.ts](src/speech-engine.ts): the speech process and its queue.
- [src/listen.ts](src/listen.ts): `createListener`, a long stream of sound to transcript segments.
- [src/speech-models.ts](src/speech-models.ts): the pinned models.
- [src/voice/voice.ts](src/voice/voice.ts): which voice says a text.

## Commands

```sh
pnpm --filter @intentic/speech test
```
