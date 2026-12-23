# cast-x11

The X11 side of cast-core: screen capture, resizing, input, the cursor and the clipboard, on Xvfb or a real X server.

## Rules

- Xvfb offers only the size it started with as its largest. Start it at the largest a viewer may ask for.
- RandR modes belong to the client that made them, so `screen::Screen` keeps its connection for the whole process.
- When streaming a person's own monitor, open no `Screen`: its size is theirs.
- Whoever starts an Xvfb with `-shmem` calls `capture::free_with_server` once it answers, or the memory segment stays.

## Key files

- [src/capture.rs](src/capture.rs): reads the screen, three ways depending on the server.
- [src/screen.rs](src/screen.rs): resizing and refitting windows.
- [src/input.rs](src/input.rs): keys, text, buttons and scrolling, per viewer.
- [src/desktop.rs](src/desktop.rs): cursor shape and clipboard.
- [src/connect.rs](src/connect.rs): connecting to a display with a given cookie file.

The code started as voxl's X11 backend (MIT, [LICENSE](../../LICENSE)).
