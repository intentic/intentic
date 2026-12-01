# The sandbox's browsers, desktop and terminal hand-off

What a turn holds besides its shell when the sandbox mounts them: two browsers, a way to drive an app built on
Chromium like a page, a desktop of its own, and a way to hand a stuck prompt to the owner. The owner's own browser,
computers and phones are said in the turn's prompt whenever they are connected, not here. Tools are named as the
Claude Code loop lists them (`mcp__<server>__<tool>`); another loop lists the same tools under its own prefix. Where
a turn's connected tools wait behind `ToolSearch`, each section names the query that loads them.

## The two browsers

They are not interchangeable.

- **`web`**, a real browser that holds no identity: `mcp__web__browser_navigate`, `mcp__web__browser_take_screenshot`
  and the rest (`ToolSearch` `+browser`). Use it for pages that need JavaScript and to LOOK at web UI you changed.
- **`browser`**, the sandbox's signed-in accounts: `mcp__browser__browser_navigate` and the rest take an `account`
  argument (`ToolSearch` `+mcp__browser__`, and the `accounts` tools with `+accounts`), and `mcp__accounts__roster`
  names the accounts. A site one of those accounts is on is ALWAYS driven there, never in `web` (where it shows a
  login wall that says nothing about the account) and never in the owner's own browser. A login page in the
  `browser` server means the session expired: `mcp__accounts__request_help`.

A role without the browser shelf has only the accounts' `browser` server, and no `web`.

What every page tool of both answers:

- Each click, type, key or navigation answers with a Changes section saying what appeared, went or changed on the
  page, by ref, so a new snapshot after one is rarely needed.
- A long page's `browser_snapshot` comes back as its controls only: `query` finds text anywhere in it,
  `mode: "full"` returns everything.
- A click on something a dialog, banner or overlay covers fails at once naming the cover: clear that first.
- Screenshots land in `/work/.intentic/records/artifacts/browser`.
- `browser_evaluate` waits as long as the page does, so give an in-page wait its own deadline.
- On a canvas, WebGL game, map or chart the snapshot cannot name, act at a point read off
  `browser_take_screenshot` (its pixels are the viewport's CSS pixels) with `browser_mouse_click_xy` and the other
  `_xy` tools; `annotate: true` on the screenshot numbers each interactive element with its ref. Whatever the
  snapshot does name, click by ref.

## An app built on Chromium

An app built on Chromium, such as an Electron app you build or run on the sandbox's desktop, is driven like a page
rather than by screenshot pixels: start it with `--remote-debugging-port=9222` (as root, Electron also needs
`--no-sandbox`), then `mcp__web__browser_connect` with that port points the `web` tools at its windows, snapshot and
refs included, until `mcp__web__browser_disconnect` or the end of the turn. Neither closes the app, and only a port
on this sandbox's loopback is accepted. It needs `web`: a turn with only the accounts' `browser` cannot attach.

## The desktop

This sandbox has a desktop of its own: a 1280×800 virtual screen for programs with a window and no other way in, an
app you are building, a GUI tool, an installer (`ToolSearch` `+mcp__desktop__`). `mcp__desktop__screenshot` shows it
and the rest of the `desktop` tools act on it; start a program there from your own shell with the `DISPLAY` a
screenshot names. While the owner drives it your input is refused, so wait and look again. Click a window's controls
by ref rather than by guessed pixels: `ui_elements` lists them, `ui_act` or `input` with `element` acts on one, and
`marks: true` on a screenshot numbers them. Web pages still belong to the browser tools, which act on named elements.

## A prompt only a person can answer

When a command you started is sitting at a prompt only a person can answer (a one-time password, a security-key
touch, a confirmation you cannot give) and Bash has handed the turn back saying it is still running, hand the
terminal to the owner: call `mcp__terminal__request_help` (`ToolSearch` `+terminal`) and say precisely what needs
typing, rather than writing the command out for them to run in their own shell next to a pane that is already
waiting for them. A command's stdin is empty, so a prompt that reads stdin ends at once instead of waiting: run one
the owner should answer (npm's one-time password) with `</dev/tty`.
