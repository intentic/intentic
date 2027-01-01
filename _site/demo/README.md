# demo

The demo at intentic.dev/demo/: the real editor, with the platform and sandboxes faked in your browser.

`boot.ts` replaces the network calls and fills storage before the app starts. The app does not know it is in a demo. The home page runs it in a frame, and screenshots and the promo video are taken from it.

## Rules

- The fakes are typed by the real contracts, so a contract change breaks this typecheck.
- A contract route the demo does not answer is a 404 and a console line.
- In the home page frame, storage is kept in memory so visitors' own demo is untouched. Do not read storage before `main.ts` has sealed it.
- In an agent's turn, `pnpm dev` starts one background preview per conversation. After 10 idle minutes it sleeps, and opening its address starts it again. Stop it with `--stop`, never by killing every Vite process.
- The build goes to `_site/site/public/demo/`, which git ignores.
- The mode and every other state (`?mode=full`, `?backup=hook`, `?reads=failing`) are declared in `src/states.ts`. A value it does not have warns in the console.

## Key files

- [src/boot.ts](src/boot.ts): the start-up order.
- [src/transport.ts](src/transport.ts): which requests the demo takes over.
- [src/daemon/procedures.ts](src/daemon/procedures.ts): the fake sandbox, by area.
- [src/platform.ts](src/platform.ts): the fake platform.
- [src/states.ts](src/states.ts): every state a page's address can ask for.
- [scripts/pictures.mjs](scripts/pictures.mjs): pictures of pages, and what is wrong on them.
- [scripts/films.mjs](scripts/films.mjs): how often the screen changes as a page is opened for the first time.
- [src/turn.ts](src/turn.ts): scripted agent turns.
- [src/fixture](src/fixture): the sample data.

## Commands

```sh
pnpm -C _site/demo dev            # http://127.0.0.1:47146/demo/
pnpm -C _site/demo dev agents     # in an agent's turn: pictures of a page
pnpm -C _site/demo dev --first agents settings/roles   # and how each opens for the first time
pnpm -C _site/demo build
pnpm -C _site/demo typecheck
```
