# reactor

The event loop the Blood servers of this repository run on, with the protocols that run over its streams: TLS, HTTP/1.1, HTTP/2, WebSocket, yamux and the terminals' deflate.

Blood has no `async`, and its tasks are threads. So a server that holds thousands of connections is one thread that asks the kernel what happened and acts on it, with one such loop per core if it needs more.

A program calls `wait` and gets events. Everything is one kind of `Stream`: a TCP connection, a child's output, a yamux stream, one HTTP/2 request. Protocols are put on a stream (`serve_tls`, then `serve_http`), which stays the same stream. Read the head of [src/loop.blood](src/loop.blood) before using it, and copy from [examples/src/server.blood](examples/src/server.blood).

## Rules

- Nothing on the loop's thread may wait: no disk that may be slow, no password hash, no `_shared/fetch`. Give such work to a thread with a `Post`.
- A full buffer is the backpressure. Nothing else may queue, so a reader that stops costs at most its own buffers.
- A protocol owns no socket and reads no clock, so its tests need neither. The head of [src/layer.blood](src/layer.blood) says how to add one.
- Everything a peer chooses has a limit, checked before it is added to anything: Blood ends the program on an overflow. Keys a peer picks go in a `std.SecureMap`.
- Linux and macOS have everything here. On Windows, Blood waits only for sockets it opened itself, so each pipe costs a thread ([shim/windows.c](shim/windows.c)): right for a control socket, wrong for thousands.

## Key files

- [src/loop.blood](src/loop.blood): the loop, its events and its settings.
- [src/duplex.blood](src/duplex.blood): the stream everything is made of, and why one can break.
- [src/streams.blood](src/streams.blood): what a program does with a stream.
- [src/turn.blood](src/turn.blood): one turn, and what makes a stream run again.
- [src/http2/session.blood](src/http2/session.blood): an HTTP/2 connection and what it may cost.
- [src/stack_tests.blood](src/stack_tests.blood): every pile of layers, with sizes around each limit.

## Commands

```sh
blood test _shared/reactor
blood test _shared/reactor -k "no input" --fuzz 60s
```
