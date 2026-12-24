# vt100

The screen of a terminal, in Blood: what a program writes goes in, and out comes the text, the cursor, and the bytes that draw the same screen on another terminal.

- [_devices/remoted/crates/terminals](../../_devices/remoted/crates/terminals) keeps one for every terminal, so that a viewer
  who joins late is drawn the screen as it stands, with the lines that have scrolled away.
- It knows what the Rust crates `vt100` 0.18 and `vte` 0.15 know and draws the same text, checked over random output, new
  sizes and recordings of full-screen programs. Where those lose text it does not: the tests that say so name them. A
  character with U+FE0F after it stays as wide as it was, as in xterm.js.
- A line that is too long for the screen stays one line of text. A new size folds no line: a lower screen gives the lines
  above the cursor to the history, and a higher one takes them back.
- Whatever a program writes, the memory is bounded: by the size of the screen, by how many lines are kept, and by 64 KiB of a
  string that never ends. The size itself is the caller's to bound.

## Key files

- [src/terminal.blood](src/terminal.blood) — the state machine: characters, control sequences, the title, the answers.
- [src/screen.blood](src/screen.blood) — the normal and the alternate screen, the modes, and drawing all of it.
- [src/grid.blood](src/grid.blood) — the lines, the cursor, the region that scrolls, and the history.
- [src/row.blood](src/row.blood) — one line, and what draws it.
- [src/width.blood](src/width.blood) — how many columns a character takes: Unicode 16, as in the crate `unicode-width` 0.2.3.
