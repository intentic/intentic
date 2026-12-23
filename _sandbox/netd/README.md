# netd

The sandbox's network daemon: it owns every port and the ingress tunnel, relays each request, and keeps the Node daemon running.

netd is the container's main process and starts Node as its child. Listeners, the tunnel, terminals, browser media and connected computers' uplinks are netd's, so they stay up while Node restarts. Node makes the decisions and tells netd over a control socket.

```mermaid
flowchart LR
    browser["Browser"] --> netd(["netd"])
    netd --> node["Node daemon"]
    netd --> preview["Dev servers"]
    node -->|control socket| netd
```

## Rules

- What must outlive a daemon restart starts in its own process group. netd ends the daemon's whole group when it restarts it, and runs that do not end with it would run beside their replacement.
- One netd per run directory. A daemon started by hand beside the sandbox's own must pass `--run-dir`.
- An older netd closes the control link on a frame kind it does not know. Node sends a new kind only to a netd that has shown it understands it.
- The tunnel is the only way in, so netd never gives up on it for long.
- Edit the wire types in Rust, never in the generated TypeScript.

## Key files

- [crates/netd/src/route.rs](crates/netd/src/route.rs): which side answers a request.
- [crates/netd/src/supervise.rs](crates/netd/src/supervise.rs): runs and restarts Node.
- [crates/netd/src/tunnel.rs](crates/netd/src/tunnel.rs): the ingress tunnel.
- [crates/netd/src/term/mod.rs](crates/netd/src/term/mod.rs): terminal sockets.
- [crates/netd/src/memguard/mod.rs](crates/netd/src/memguard/mod.rs): the memory guard.
- [crates/netd-wire/src/lib.rs](crates/netd-wire/src/lib.rs): the control socket's frames.

## Commands

```sh
(cd _sandbox/netd && cargo test)          # also rewrites the contract's generated files
bash _tools/scripts/image/build-netd.sh   # the binary for the sandbox image
```
