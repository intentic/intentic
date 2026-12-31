---
name: panels
description: Make a repo's apps runnable and previewable here and on the owner's computers (`.intentic/run.json`, a dev script). Use whenever you scaffold or work in a repo the user should start or preview.
---

# Apps (per repository)

An **app** is something a repository runs. The repository declares its apps in `.intentic/run.json`, or Start finds
one in its own files. Each app runs **here** (in the sandbox) or **on one of the owner's computers**. Its window is the
app's **preview**: a web app's page framed beside the editor, a program's window on the sandbox desktop, or the
computer's screen. Ports and an `operator/` folder are details of an app, not things of their own.

The owner sees every app in **Apps** (its tile on the rail; the ▷ on a repository's row in the file tree opens it on
that repository): one lane for the sandbox, then one per connected computer, each app a row with its Run and Stop, and
for one running here its Preview and Share.

## One file for a repository's apps: `.intentic/run.json`

Each entry of `targets` is one app.

```json
{
  "targets": [
    { "name": "web", "description": "The shop", "command": "pnpm dev" },
    { "name": "api", "command": "pnpm --filter api dev", "env": { "WEB_ORIGIN": "{previewUrl:web}" } },
    { "name": "desktop", "device": "my-pc", "build": "cargo xwin build --release --target x86_64-pc-windows-msvc",
      "artifact": "target/x86_64-pc-windows-msvc/release/app.exe" }
  ]
}
```

- **`command`: the app runs in the sandbox**, from the repo root, with `PORT` and the desktop's `DISPLAY` (below). Its
  preview is `preview-<repo>--<name>-<sandboxId>.<zone>`, with its own Run and Stop, so several apps run side by side;
  its name is lowercase letters, digits and dashes. An `env` value `{previewUrl:<app>}` is a sibling app's preview
  address, which is how a web app finds its API. A Node repo installs first.
- **`command` with a `device` and no `artifact`: a job.** It runs here, does its work on that computer some way of its
  own (installing a system on it over the network) and ends; its exit code says how it went, and Apps shows the last
  line it printed, so make that line say what came of it. It gets no `PORT` and no preview, and must not wait to be
  stopped. `devices run <name>` runs it in a shell and ends with its exit code. Its row is on that computer's lane,
  whether its agent answers or not. Started from Apps, the command may use `devices reach`, `copy` and `exec` on that
  one computer. A job whose work is on none of them (it publishes something, it starts a CI run) says
  `"device": "sandbox"` and is on the sandbox's lane.
- **`artifact`: the app runs on one of the owner's computers**: `build` here, carry the artifact, start it there (the
  device skill; `devices run <target>` is the same run an agent types). Running it again stops the run already going
  there; the computer's lane in Apps shows its state with Stop, Restart and its log, and `devices stop <target>` ends
  it from a shell. A program you start there with `app_start` is listed on that computer's lane too, under its own
  name. While the build runs in the owner's tree, lands into that repository wait for it, and the row says what the
  running program was built from ("Built from abc1234 · 3 lands since"), so a Restart is the way to the newest work.
  From an agent's shell `devices run` will not replace a run of the app the conversation did not start: ask the
  owner, then pass `--replace`. A long-lived program on a computer always goes through `devices run`/`devices start` or
  `app_start`, never `nohup … &` through `run_command`, which leaves it on no list anything can stop.
  A stop asks the program to close first (WM_CLOSE to a window, a Ctrl-Break to a Windows console program, SIGTERM
  elsewhere) and forces it after 5 seconds; `"stopGraceSeconds": 60` gives one that saves on exit longer.
- An app with both runs in either place.

Declare an app whenever the owner should be able to run something with one press. Once the file declares an app with a
`command`, Apps lists those instead of what Start would find.

A project kept at the workspace root itself (`/work` is its repository, with no repository folder around it) keeps its
file at `/work/.intentic/run.json`, beside the sandbox's own state. Its commands run from `/work`. The editor calls that
repository `root`: its ▷ is on the Files toolbar, since the root has no row in the tree, and its apps' previews are
`root--<name>`. The root repository tracks this one file, so an agent's edit lands like code. Don't move the file into a
subfolder: a folder that isn't a repository of its own is never offered a Run.

## A conversation's own checkout: `.worktreeinclude` and `.intentic/checkout.json`

Each conversation works in its own checkout, which starts with the tracked files only (plus the mirrored
`node_modules`, `.venv` and `dist`). Two files at the repository's root fill the gap:

- `.worktreeinclude`, gitignore-style lines naming ignored files to copy from the main checkout into every new one
  (`.env*`, `config/local.json`). Only files git ignores are copied, within a size budget; `..` lines are refused.
- `.intentic/checkout.json`, `{"setup": {"command": "…"}, "archive": {"command": "…"}}` (optional `files` to pin and
  `timeoutSeconds`). `setup` runs once from the new checkout's root before the conversation's first turn, and its
  output is told to that turn; `archive` runs before the checkout is removed, and a failing one keeps the checkout.
  Neither runs until the owner approves its exact command and the files it names on its card, so editing the
  script asks again. Write one only when the project needs it, and tell the owner it waits for their approval.

Files only a checkout held, ignored or left out of its commit (an `.env` it wrote, a dev database, a clone with unpushed
work), are moved to the trash, never deleted, when the checkout is removed; the Storage card lists them under Trash.

## The app Start finds without one

With no app declared with a `command`, the repository's own Start runs the first of these it has (the daemon's
`/opt/sandbox/dist/panels/run-plan.js`, in every sandbox; `_sandbox/sandbox/src/panels/run-plan.ts` where the intentic
source is checked out):

1. A **`Procfile`** at the repo root, one `name: command` line per process, as Heroku and foreman read it. The `web`
   entry (or the only one) gets `PORT`; the others run beside it with `PORT` unset, and stop when it stops.
2. **`operator/package.json`** with a **`dev` script**: an operator app kept beside the repo's code (the code calls it a
   panel).
3. The root **`package.json`**'s `dev` script, else its `start` script.
4. A **`Cargo.toml`** with exactly one binary cargo can pick: `cargo run` (with `-p`/`--bin` for a workspace with one
   binary member, or the package's own binary out of several). Several binary members and no `default-members` is a
   choice the repo makes itself, with a Procfile.

Node runs install first when `node_modules` is missing (`pnpm install`); a Cargo run builds as it starts. A repo with
none of these lists with **Make it startable**, which asks an agent to declare its apps in `.intentic/run.json`.

For a web app:

- The dev server MUST honor the **`PORT`** environment variable: the daemon assigns a free port at start and
  injects it. Do not hardcode a port.
- Bind `0.0.0.0` only if the framework defaults to localhost-only; the proxy connects over 127.0.0.1.

Every run is also handed the **sandbox desktop's `DISPLAY`**, so a game or a desktop app opens its window there; the
preview shows that window instead of a page (it must set `_NET_WM_PID`, as winit, SDL, GTK and Qt do). Nothing
declares which an app is: a port that answers makes it a web app, a window makes it a desktop app.

The daemon routes `preview-<repo>-<sandboxId>.<zone>` to the assigned port. The repo name is part of the preview
subdomain, so keep repo names DNS-safe: lowercase letters, digits and hyphens only, at most 42 characters.

A server you start yourself from a terminal is an app too once its port is forwarded: Apps lists it on the sandbox's
lane, under its port, until it stops.

## Rules that make previews work

- The preview proxy forwards the request's Host header (`preview-<repo>-<sandboxId>.<zone>`) unchanged. Dev servers that
  validate hosts must allow it, for Vite (and Astro): `server: { allowedHosts: true }` (or list the host).
  HMR websockets are proxied too.
- Preview addresses are PUBLIC unless the owner made previews members-only (Sandbox ▸ Access ▸ Ways in): do not serve secrets on
  them. Sharing an app goes through its Share.
- An operator app is a normal web app: install its own deps in `operator/` (its `package.json`).
- **Declare `color-scheme` on the page.** The browser draws the scrollbar, the form controls and the canvas
  under a transparent page from the PAGE's own declaration: a framed page inherits neither the editor's around
  it nor the reader's OS preference. A dark app that declares nothing gets the light-mode scrollbar in the
  preview — a pale bar down the side of a dark app. One line, in the app's own stylesheet:

  ```css
  html { color-scheme: dark; } /* or `light`, or `light dark` for a page that follows the reader */
  ```

## Talking to the daemon from an app

An app's own backend can call the sandbox daemon (workspace files, git, inventory, …) without any browser
login: the daemon injects two env vars into every process Start runs, and into a job started from Apps:

- `INTENTIC_DAEMON`: the daemon base URL (e.g. `http://127.0.0.1:8787`).
- `INTENTIC_PANEL_TOKEN`: send it as the `x-intentic-panel` request header; the daemon accepts it in place of
  a Google bearer. Keep it server-side (never expose it to the app's browser code).

Processes are not persisted: after a sandbox restart, apps are stopped until started again from Apps.

## Handing an app over as ONE file

A preview address needs the sandbox running. When the user wants to *keep* or *send* a small app — a report with
interactive charts, a calculator, a prototype — build it into a single self-contained HTML file: no server, no
CDN, opens from disk anywhere. For a Vite app:

```sh
pnpm add -D vite-plugin-singlefile
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
export default defineConfig({ plugins: [/* your framework plugin, */ viteSingleFile()] });
```

`pnpm build` then writes `dist/index.html` with every script, style and small asset inlined. Check it the
honest way — serve `dist/` (`python3 -m http.server 8000 --bind 127.0.0.1` in it; the browser tools refuse
`file://`), open `http://localhost:8000/` with them and look — and hand it over by path, or copy it
under `public/` **only** when a link was asked for, saying plainly that `public/` is served on the open
internet. Fonts and images referenced by URL still leave; inline them (base64) or use system fonts if the
file must work offline. A framework that cannot build to static (a server-rendered app) cannot be handed over
this way; say so rather than shipping a file that only works next to its server.
