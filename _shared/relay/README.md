# relay

How the tunnel's two Rust ends relay HTTP: one body type, one list of what never crosses a hop, one reading of a request's host, one HTTP/1.1 exchange over any byte stream with upgrades spliced, and one redial ladder.

- Built by path by the edge ([_platform/ingress](../../_platform/ingress)) and by the sandbox's netd
  ([_sandbox/netd](../../_sandbox/netd)), including its `tunnel` crate, so the two ends read a request the same way.
  Its own Cargo workspace, tested apart from either.

## Rules

- `exchange` is the only upgrade splice either end has: every relayed stream goes through it.
- Route by `host_of`: the request target's own authority wins over a `Host` header.
- `tls::provider` is aws-lc-rs, which offers the post-quantum X25519MLKEM768 key exchange first. ring has none, and
  recorded traffic could be decrypted later. Every crate built against this one selects aws-lc-rs too.
- Nothing here knows about sandboxes, grants or previews.

## Key files

- [src/exchange.rs](src/exchange.rs): one HTTP/1.1 exchange over any stream, an upgrade spliced on a 101.
- [src/headers.rs](src/headers.rs): hop-by-hop headers, upgrades, the host a request names, its leftmost label.
- [src/backoff.rs](src/backoff.rs): the jittered redial ladder netd's carriers and supervisor climb.
- [src/body.rs](src/body.rs): the one body type every relayed request and answer is carried in.
- [src/keepalive.rs](src/keepalive.rs): ends a TCP connection whose peer went away without closing it.

## Commands

```sh
(cd _shared/relay && cargo test)
```
