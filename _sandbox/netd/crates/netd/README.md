# intentic-netd

The binary of the sandbox's network daemon: it owns every port and the ingress tunnel, relays each request to the Node daemon or a preview, and runs Node as its child across restarts.

It is the container's main process: `docker-entrypoint.sh` starts it with Node's command line after `--`. It speaks [netd-wire](../netd-wire) with Node, answers the browser what [browser-wire](../browser-wire) names, and dials the edge through [tunnel](../tunnel).

## Rules

- One thread runs the event loop, from [reactor](../../../../_shared/reactor). Nothing on it may wait for a disk, a process or a name: that is work for a task.
- It remembers what Node last told it (ports, certificate, tunnel) and applies it again at start, so a Node that crashes before it speaks still leaves netd answering its vitals.
- What it writes (`memory-kills.jsonl`, `netd-kills.jsonl`, `pressure.jsonl`) is read by the daemon, in the daemon's shapes.

## Key files

- [src/main.blood](src/main.blood): how the process starts.
- [src/route.blood](src/route.blood): which side answers a request.
- [src/proxy.blood](src/proxy.blood): how each request is relayed.
- [src/supervise.blood](src/supervise.blood): runs Node, restarts it and ends what it left behind.
- [src/fallback.blood](src/fallback.blood): starts the last build that booted, after three failed starts.
- [src/switching.blood](src/switching.blood): switches to a release's program that `ic` put beside the running one, and back.
- [src/memguard/guard.blood](src/memguard/guard.blood): kills a runaway process before the kernel picks one.
- [src/feed.blood](src/feed.blood): tells the daemon which files of the checkouts changed.
- [src/dials.blood](src/dials.blood): holds the tunnels to the edge.
- [src/filesd/carry.blood](src/filesd/carry.blood): sends requests for files to [filesd](../../../filesd), and to Node what filesd leaves.
- [src/uplinks.blood](src/uplinks.blood): the uplinks of connected computers.

## Commands

```sh
eval "$(_tools/blood/setup.sh)"
blood test _sandbox/netd/crates/netd
blood test _sandbox/netd/crates/netd/tests      # the real binary on real ports
_tools/blood/build.sh linux-x64 netd.main _sandbox/netd/dist-bin/intentic-netd
```
