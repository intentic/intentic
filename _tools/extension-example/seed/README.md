# Example extension

A working intentic extension with one contribution of every kind (rail view, watched file, setting, command, CLI, agent tools, agent skill), built to be copied and reshaped into your own.

- The agent leaves notes with `intentic-example add "…"`; the Example tile in the rail lists them and badges the unread count.
- [intentic-extension.json](intentic-extension.json) declares everything the code registers and the one sandbox route it may call. The host refuses anything else, so the manifest is what the install dialog shows.
- `contributes.files` refreshes the view when the notes file changes. The query key in [src/useNotes.ts](src/useNotes.ts) must keep the name `example-notes`.
- `contributes.bin` puts [bin/intentic-example](bin/intentic-example) on the agent's PATH; `contributes.agent` ships the skill in [plugin/](plugin).
- `contributes.tools` gives the agent `list_notes` and `add_note`, defined in [src/server.ts](src/server.ts). Declare each tool's `effect`: one without it is treated as destructive.
- Use the host's classes in views (`text-muted`, `bg-card`). One-off values such as `w-[37px]` render as nothing.

## Key files

- [src/extension.ts](src/extension.ts) — `activate`: every registration, each declared in the manifest.
- [src/notes.ts](src/notes.ts) — reads the notes file through the typed sandbox client.
- [src/server.ts](src/server.ts) — the backend: the agent's tools, handed to the host.
- [src/ExampleView.vue](src/ExampleView.vue) — the rail view.
- [test/activate.test.mjs](test/activate.test.mjs) — runs the built bundle against a host stub that enforces the manifest.

## Build, test, publish

```sh
pnpm install
pnpm build        # two ES modules: dist/extension.js (the UI) and dist/server.js (the backend)
pnpm typecheck
pnpm test         # needs the build
```

- Rename `publisher`, `name` and the ids in the manifest and the code before anything else.
- Commit `dist/`: a sandbox runs the commit its owner approved as it is, with no install or build step.
- Install it in your own sandbox by pinned commit. To list it, keep `intentic-extension.json` at the root of a public
  GitHub repository and add the `intentic-extension` topic. See <https://intentic.dev/docs/>.
