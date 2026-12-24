# netd-wire

The control socket between netd and the Node daemon: length-prefixed JSON frames over one Unix socket, with netd owning every socket and byte and Node making every decision about them.

## Rules

- [netd](../netd) speaks this package. The daemon speaks the TypeScript made from it, in `_shared/sandbox-contract/src/netd/generated/`. Change the types here and write the files again, never by hand.
- Either side may ask: an `Ask` with an id is answered by an `Answer` or a `Refused` with the same id, and the asker waits only so long. Everything else is told and never answered.
- netd and Node update at different times. An older netd closes the link on a kind of frame it does not know, so Node sends a newer kind only after netd has shown that it knows it.
- A browser never sees any of this. What it sees of netd is [browser-wire](../browser-wire).

## Key files

- [src/netd_wire.blood](src/netd_wire.blood): the framing and its limits, and the environment netd gives the daemon it starts.
- [src/messages.blood](src/messages.blood): every frame.
- [src/config.blood](src/config.blood) and [src/routes.blood](src/routes.blood): what Node tells netd to listen on and where requests go.
- [src/generated.blood](src/generated.blood): the TypeScript and its manifest.
- [../netd/src/link.blood](../netd/src/link.blood): netd's half of the socket.

## Commands

```sh
blood test _sandbox/netd/crates/netd-wire      # a stale TypeScript file fails the first run and is rewritten
```
