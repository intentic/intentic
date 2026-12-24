# fetch

An HTTPS client that waits for its answer, for the Blood code of `ic` and the mobile app.

It speaks HTTP/1.1 over [awslc](../awslc)'s TLS, since Blood's own HTTP package does TLS with Blood's own cryptography, which nothing here may trust with a secret.

`fetch.call` asks and reads the whole answer. `fetch.Http` is the same in steps, for bodies too large to hold. `fetch.events` reads an event stream, and `fetch.download` brings a file, resuming where a connection broke.

## Rules

- It blocks the thread that asks, so never call it on a [reactor](../reactor) loop. `Cancel` ends a request from another thread, wherever it is waiting.
- There is no time limit unless you set one. `connect`, `idle` and `total` are separate, because a download may take an hour while a server that says nothing for thirty seconds is dead.
- Heads, events, redirects and the bodies of `call` have limits, and passing one is an error: they come from a stranger.
- Proxies are used only when given. The head of [src/http.blood](src/http.blood) says this and what else differs from other clients.

## Key files

- [src/http.blood](src/http.blood): the service, and `call` and `events` on top of it.
- [src/request.blood](src/request.blood): what a request can say, and how it looks on the wire.
- [src/live.blood](src/live.blood): the client itself: redirects, kept connections, streamed bodies.
- [src/stub.blood](src/stub.blood): the client for tests, which answers from a table.
- [src/dial.blood](src/dial.blood): connecting to the first address that answers, IPv6 or IPv4.
- [src/download.blood](src/download.blood): files that survive a broken connection.
- [shim/resolve.c](shim/resolve.c): a name lookup that can be given up on, which `getaddrinfo` alone cannot.

## Commands

```sh
blood test _shared/fetch
```
