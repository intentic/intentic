# browser-wire

Everything a browser sees of a sandbox's netd and of the edge in front of it outside the daemon's oRPC contract: the terminal socket, the browser view socket, netd's vitals, the WebTransport path and the verdict the edge refuses a request with.

- The only definition of those names and shapes. Both ends build it: [netd](../netd) answers the terminal and vitals
  paths, and the edge (`_platform/ingress`) answers the WebTransport session and sets the verdict header.
- The browser view (`/system/browser-view`) is answered by the Node daemon until netd takes it over as it took the
  terminal. Its messages are here already, so the daemon and the editor read one definition: every client message,
  every server message, and the tag byte each picture of an older daemon's starts with (a window's picture is on its media socket). Its `state` carries one browser window whole, as
  the contract's `BrowserSession` with its `seq`, which this crate passes through without reading.
  Point mode's questions ride the same socket, each answered under the id it was asked with: `inspect` (the element
  at a point of the picture: its role, name, text, selector, locator and box) and `capture` (a still of a rectangle of
  the picture). Neither needs control of the window, so a viewer only watching may ask.
- A connected computer's screen and terminals (2026-11-20) are the media socket's and the terminal's own protocols at
  other paths: `/system/device-media/<device>/<session>` and `/system/device-terminal/<device>/<session>`, which netd
  carries down the uplink the computer's `intentic-remoted` dials at `/system/device-uplink`. The paths, the uplink's
  header and close codes, and the socket directory Node reaches remoted through are here, so netd, remoted and the
  editor read one definition. A terminal socket takes a fresher `token` as a media socket does; netd's own terminal,
  opened with a ticket, ignores it.
- Standalone rather than a member of netd's workspace, like [tunnel](../tunnel), because the edge builds it by path
  from its own workspace.
- The editor reads the same types in TypeScript. `cargo test -p browser-wire` writes them, with a manifest the
  contract's lock pins, into `_shared/sandbox-contract/src/netd/generated/`; edit the Rust, never the generated file.
- Nothing here crosses the control socket between netd and Node. That is [netd-wire](../netd-wire).

## Key files

- [src/lib.rs](src/lib.rs) — every path, header, message and verdict, and the test that writes their TypeScript.
- [Cargo.toml](Cargo.toml) — why the crate stands outside netd's workspace.
- [../netd/src/vitals.rs](../netd/src/vitals.rs) — where netd answers the vitals this crate shapes.
