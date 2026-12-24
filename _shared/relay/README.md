# relay

How the tunnel's two ends relay HTTP: one list of what never crosses a hop, one reading of a request's host, one HTTP/1.1 exchange over any byte stream with upgrades spliced, and one schedule for dialling again.

[The edge](../../_platform/ingress) and [netd](../../_sandbox/netd/crates/netd) both use it, so they read a request the same way. It runs on [reactor](../reactor)'s loop.

## Rules

- `relay.ask` and `relay.answer` are the only splice of an upgrade either end has: every relayed stream goes through them.
- Route by `host_of`: the authority in the request's target wins over a `Host` header.
- Nothing here knows about sandboxes, grants or previews.

## Key files

- [src/exchange.blood](src/exchange.blood): one HTTP/1.1 exchange over any stream, and the splice after a 101.
- [src/headers.blood](src/headers.blood): hop-by-hop headers, upgrades, and the host a request names.
- [src/backoff.blood](src/backoff.blood): the jittered waits netd's tunnels and supervisor share.
- [src/keepalive.blood](src/keepalive.blood): ends a TCP connection whose peer went away without closing it.

## Commands

```sh
blood test _shared/relay
```
