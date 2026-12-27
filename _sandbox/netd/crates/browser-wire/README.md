# browser-wire

Everything a browser sees of a sandbox's netd and of the edge in front of it, outside the daemon's oRPC contract: the terminal socket, the browser view and media sockets, the vitals, the WebTransport path and the edge's verdict on a request it refuses.

This is the only definition of those names and shapes, for netd, the edge, castd, remoted, the Node daemon and the editor.

## Rules

- The editor reads the same types in TypeScript, in `_shared/sandbox-contract/src/netd/generated/`. Change them here and write the files again, never by hand. The contract's lock then says what was removed.
- A connected computer's screen and terminals, and a phone's screen, use the same protocols at other paths (`/system/device-media/…`, `/system/device-terminal/…`), carried down the uplink its remoted, or the phone's app, dials.
- A media or terminal socket takes a fresher `token` while it is open. netd's own terminal is opened with a ticket and ignores it.
- What crosses the control socket between netd and Node is [netd-wire](../netd-wire), not this.

## Key files

- [src/browser_wire.blood](src/browser_wire.blood): paths, vitals, the terminal's messages and the verdict.
- [src/view.blood](src/view.blood): the browser view's messages.
- [src/media.blood](src/media.blood) and [src/frame.blood](src/frame.blood): the media socket's messages and binary frames.
- [src/uplink.blood](src/uplink.blood): a connected device's uplink.
- [src/generated.blood](src/generated.blood): the TypeScript and its manifest.

## Commands

```sh
blood test _sandbox/netd/crates/browser-wire      # a stale TypeScript file fails the first run and is rewritten
```
