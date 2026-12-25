# intentic-browser-wire

What the desktop app and the program Intentic Browser's windows are in say to each other, and how it is put on their socket.

## Rules

- Both sides build this crate, and the app can be newer or older than the engine beside it. `SPEAKS` says which words they know: raise it with every change here, or an app draws nothing with an engine it does not understand. A test holds you to it.
- A message is one line of JSON and the bytes that go with it, each after its length. Pictures, pages and DevTools messages go as bytes.

## Key files

- [src/lib.rs](src/lib.rs): `Order` is what the app says, `Word` what the windows say back, `About` what they need answered.
