# cast-server

castd's sockets: the media socket every viewer of a window opens, the control endpoints beside it, and the UDP port their peer connections use.

## Key files

- [src/run.blood](src/run.blood): `cast.server.run`, the loop a program calls. It returns when the program's `Desk` is told to
  end.
- [src/server.blood](src/server.blood): the upgrade and its tokens, and which request goes where.
- [src/media.blood](src/media.blood): one viewer's socket, from its `hello` to its end. [src/act.blood](src/act.blood) is what
  a message does to the window.
- [src/controls.blood](src/controls.blood) and [src/answers.blood](src/answers.blood): `/health`, `/geometry`, `/pin`,
  `/crop`, `/stats`, `/wait` and the words they answer with.
- [src/records.blood](src/records.blood) and [src/desk.blood](src/desk.blood): recordings and screenshots, whose slow parts
  (a PNG, a file) run on tasks of their own.
- [src/port.blood](src/port.blood): the UDP port.
- [src/client.blood](src/client.blood) and [src/client_peer.blood](src/client_peer.blood): a viewer without a decoder, for
  castd-bench and the tests.

## What a program brings

- **A `reactor.Loop`.** Every socket is on it, and one thread runs it. A program listens on what it likes and hands the
  streams over as `Who.Door`; castd listens on a Unix socket, and remoted carries streams of its own (`Loop.outside`). A
  program that routes requests itself uses `cast.media.Viewers` alone: `open` upgrades a request, `seat` takes a stream that
  is a WebSocket already.
- **A `cast.media.Scene`**: the hub, and the input the platform takes. The capture and encode tasks and the desk's tasks wake
  the loop through the hub's wakers.
- **Nothing of X11 and nothing GPL.** Neither is reachable from here.

## Bounds

| What | How much |
| --- | --- |
| A viewer's message | 24 MiB |
| What waits for a viewer that does not read | 128 MiB, then it is let go; pictures stop long before, at the flow gate |
| Recordings at once | 8, then `503` |
| Requests' heads | the reactor's (`431` past them) |
