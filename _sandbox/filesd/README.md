# filesd

Carries the bytes of the workspace's files, so that reading, saving and downloading them goes on while the Node daemon is busy, stuck or starting again.

Node decides and filesd carries. netd asks Node once per session what a person may read and write, and sends that answer (the pass) along with each request. filesd holds nobody's session and asks nobody anything. Whatever it is not sure of it leaves alone, and netd gives the same request to Node.

```mermaid
flowchart LR
    browser["Browser"] --> netd(["netd"])
    netd -->|who may do what?| node["Node daemon"]
    netd -->|request and pass| filesd(["filesd"])
    netd -->|what filesd leaves| node
    filesd --> disk["Workspace"]
```

## Rules

- A path is asked about twice: as it is spelled, and as where it really leads. Each name is opened without following it, so no link and no swap in between gets anybody further.
- What the daemon answers, filesd answers alike to the byte, or leaves. [The same tests](../sandbox/src/workspace/filesd/files-rules.testing.ts) run against both, and a new rule goes there first.
- It never writes the sandbox's own state. Only Node does, which reads it back and acts on it.
- A thread stands at each request. A disk that hangs stops whoever touches it, so each disk has a gate for a few threads and the rest serve everyone else. Every other server here is an event loop, which one dead network share would stop.
- A large file goes out on the client's own connection, where that is a plain one: the kernel moves it, and neither filesd nor netd ever holds it. Through the tunnel netd encrypts, so the bytes pass through netd.
- It is a process of its own because the end of netd is the end of the container. Its own end cuts off everybody's transfers, so nothing a client or a disk says may overflow a sum.

## A folder as a drive

Mounting a workspace folder on somebody's computer (WebDAV, say) is not here yet. It would attach as routes in [serve.blood](src/serve.blood), with a pass netd asks for once per mount. Locks and renames are Node's to decide: they move history and what agents watch.

## Key files

- [src/serve.blood](src/serve.blood): the routes.
- [src/rules.blood](src/rules.blood): who may do what, by the pass.
- [src/desk.blood](src/desk.blood): how a path is followed.
- [src/mounts.blood](src/mounts.blood): the gates.
- [the netd side](../netd/crates/netd/src/filesd): grants, proofs, and filesd's process.
- [the Node side](../sandbox/src/workspace/filesd): what a pass says.
