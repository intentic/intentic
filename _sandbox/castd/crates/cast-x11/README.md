# cast-x11

The X11 side of cast-core: screen capture, resizing, input, the cursor and the clipboard, on Xvfb or a real X server.

It speaks the X protocol itself, over a socket, and links no X library. Only shared memory needs C, in [shim](shim).

## Rules

- Xvfb offers only the size it started with as its largest. Start it at the largest a viewer may ask for.
- RandR modes belong to the client that made them, so the resizer keeps its connection for the whole process.
- When streaming a person's own monitor, make no resizer: its size is theirs.
- Whoever starts an Xvfb with `-shmem` marks its memory for removal once it answers, or the segment stays.

## Key files

- [src/capture.blood](src/capture.blood): reads the screen, three ways depending on the server.
- [src/resizer.blood](src/resizer.blood): resizing and refitting windows.
- [src/input.blood](src/input.blood): keys, text, buttons and scrolling, per viewer.
- [src/desktop.blood](src/desktop.blood): cursor shape and clipboard.
- [src/connection.blood](src/connection.blood): connecting to a display with a given cookie file.

The code started as voxl's X11 backend (MIT, [LICENSE](../../LICENSE)).

## Commands

```sh
blood test _sandbox/castd/crates/cast-x11
```
