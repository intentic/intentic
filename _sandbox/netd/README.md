# netd

The sandbox's network daemon: it owns every port and the ingress tunnel, relays each request, and keeps the Node daemon running.

netd is the container's main process and starts Node as its child. Listeners, the tunnel, terminals, browser media and connected computers' uplinks are netd's, so they stay up while Node restarts. Node makes the decisions and tells netd over a control socket.

```mermaid
flowchart LR
    browser["Browser"] --> netd(["netd"])
    netd --> node["Node daemon"]
    netd --> filesd["filesd"]
    netd --> preview["Dev servers"]
    node -->|control socket| netd
```

## Rules

- What must outlive a daemon restart starts in its own process group. netd ends the daemon's whole group when it restarts it, and runs that do not end with it would run beside their replacement.
- The daemon's first crash is answered at once. Only one that dies again within a minute waits, longer each time.
- Memory is kept in three groups: `daemon` for netd and Node, `helpers` for what everything else relies on (the extensions, the model translator, filesd), `workload` for the rest. A program that fills `workload` ends there, so what goes into `helpers` must stay small.
- One netd per run directory. A daemon started by hand beside the sandbox's own must pass `--run-dir`.
- An older netd closes the control link on a frame kind it does not know. Node sends a new kind only to a netd that has shown it understands it.
- Up is not the same as open. The daemon says with each pong which areas its start still holds closed, and the vitals pass that on. netd never kills the daemon for an area that stays closed; it only says so. The exception is a program just switched to: netd goes back to the one before.
- The tunnel is the only way in, so netd never gives up on it for long.
- Edit the wire types in Blood, never in the generated TypeScript.

## Key files

- [crates/netd](crates/netd): the program. Its README maps the source.
- [crates/tunnel](crates/tunnel): the ingress tunnel's wire, which the edge shares.
- [crates/netd-wire](crates/netd-wire): the control socket's frames.
- [crates/browser-wire](crates/browser-wire): what a browser sees of it.

## Commands

```sh
eval "$(_tools/blood/setup.sh)"
for package in netd netd/tests tunnel netd-wire browser-wire; do blood test _sandbox/netd/crates/$package; done
bash _tools/scripts/image/build-netd.sh   # the binary for the sandbox image
```
