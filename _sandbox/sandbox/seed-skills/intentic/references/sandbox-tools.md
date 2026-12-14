# The sandbox's browsers, desktop, terminal hand-off and the owner's own things

What a turn holds besides its shell when the sandbox mounts them: two browsers, a way to drive an app built on
Chromium like a page, a desktop of its own, a way to hand a stuck prompt to the owner, and the owner's own computers,
browser, sound and cameras where their cards lend them; and in every shell, `backup` for whether the work is on its
remote. The owner's phones are said in the turn's prompt whenever they
are connected, not here. Tools are named as the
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

## The owner's computers

The owner's own computers, where connected, sit behind one `devices` server whose every tool takes `device`, the
computer it acts on. Where a turn starts without it, `mcp__reach__devices` lists them, says each computer's
environments and the paths they share, and loads `mcp__devices__…` for the rest of the turn (then `ToolSearch`
`+mcp__devices__`).

- When something has to happen out there, DO IT and report what came back; never write a command out for the owner
  to run on a machine you can reach.
- `run_command` takes a working directory and a deadline of up to ten minutes; `read_file` / `write_file` /
  `list_dir` reach that machine's own tree.
- `devices copy <from> <to>` in your shell moves a file or a folder between this sandbox and one of them either way
  without its bytes passing through you (one side written `<device>:<path>`); never `docker cp`.
- `devices exec <device> -- <command>` builds or tests this checkout there in a mirror it keeps in step (changed
  files only, results back with `--fetch`); `gpu-run --on <device>` for its GPU.
- `list_sandboxes`, `manage_sandbox`, `swap_sandbox` and `sandbox_logs` act on this sandbox's own container;
  `inspect_sandbox` reads another sandbox's conversations and logs there, never `docker exec`.
- What they lend this sandbox natively (a GPU, a screen, their sound, their cameras) and the switch each one needs is
  what `host-capabilities --all` lists.
- A Windows computer with WSL is ONE computer with several environments, never machines to keep in step:
  `run_command`'s `in` picks the side (omitted, the metal; `in: "wsl:<distro>"` a distro; `in: "windows"` from inside
  a distro runs PowerShell on the Windows side). One Docker engine serves every environment of a computer, and the
  same files have two names (`C:\Users\<you>` is `/mnt/c/Users/<you>` from a distro).

Two limits ride with it: anything that restarts, updates, rebuilds or removes THIS sandbox ends your own turn
mid-sentence, so say so and get a yes first; and a call refused for a switch that is off is the owner's decision,
never routed around: ask for it on a card with `capabilities request <device> --set <switch>=on --why "…"`.

## The owner's own browser

The owner's OWN browser, where connected (its `mcp__<id>__` tools, `ToolSearch` `+mcp__<id>__`), runs on their
computer with their sessions in it, and they are using it while you work: your pages open in a window of your own,
behind theirs. It is the way to do what has to be THEM and no sandbox account covers: a site behind their login, a
passkey, a page a datacentre IP cannot load; its skill holds the rules for acting in one. It is NOT for a site the
sandbox holds its own signed-in account on (`mcp__accounts__roster` lists them): that site goes through the `browser`
server with its `account`, and asking this browser for it is refused. Reach for it BEFORE a browser on a connected
machine, whose `browser_*` tools open a separate profile signed into nothing. When a call answers that the browser is
closed, that is a shut laptop: say so, rather than opening a browser somewhere else.

## Hearing the owner's computers

Where a computer's card allows it ("Hear what this computer plays", "Hear its microphone"):

- For words, the `audio` tools (`mcp__audio__sources`, `listen`, `transcript`, `stop`, `sessions`; `ToolSearch`
  `+audio`) transcribe a source into a transcript you read with `transcript`, waiting on the next words with `wait`
  rather than polling.
- `<device>:output` and `<device>:mic` follow the computer's default output and microphone; to hear one device in
  particular (headphones, a second microphone), name it as `<device>:output:<endpoint>` or
  `<device>:mic:<endpoint>` from the listing, which marks the default.
- For the sound itself, `host-audio record <device>:output -o out.wav` records one source (`host-audio sources`
  lists them), and each granted source is also a PulseAudio source any program records from:
  `ffmpeg -f pulse -i <device>.output out.wav`, `parecord -d <device>.mic` (one device's as
  `<device>.mic.<endpoint>`).
- Transcription runs on this sandbox's CPU, never through `gpu-run`, so start one session per source and leave the
  rest to it.

Either way the computer shows "listening" and hears the owner's real sound: never start listening or recording
unasked, only for what the person asked for, and stop every session and recording once that is done. A source that is
not granted, or a session that stopped as `revoked`, is the owner's decision: ask for the switch with
`capabilities request <device> --set hearOutput=on --why "…"` (`hearMic` for the microphone), and never route around
it through another source or program.

## Seeing through the owner's cameras

Where a computer's card allows it ("See through its cameras"):

- The `camera` tools (`mcp__camera__cameras`, `snapshot`, `controls`, `watch`, `events`, `stop`, `sessions`;
  `ToolSearch` `+camera`) list them, take a snapshot you see as an image, change zoom, focus, exposure, pan and tilt,
  and run watching sessions that keep a frame every few seconds or on a change and can wake this conversation when
  the scene changes.
- For video in the shell, `host-camera` (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`,
  `host-camera record <device>:default --seconds 10 -o clip.mkv`,
  `host-camera stream <device>:default | ffmpeg -f mjpeg -i - …`, and
  `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV
  (`cv2.VideoCapture("http://127.0.0.1:8090/")`) or a browser reads.

A camera sees the owner's REAL room and its light comes on while anything here reads it: never look, record or watch
unasked, only for what the person asked for, set back any control you changed, and stop every session and stream once
that is done. A camera that is not granted, or a session that stopped as `revoked`, is the owner's decision: ask for
the switch with `capabilities request <device> --set seeCamera=on --why "…"`, and never route around it through another
camera, a program or a screenshot.

## Whether the work is backed up: `backup`

`backup` answers, for every repository of the main tree, whether what is saved is on its remote, from any shell:

- `backup status` (or bare `backup`): one line a repository, backed up (and when it last went), versions waiting a
  moment to go, going now, no remote, or not backed up with the problem's kind in plain words. Under a problem: the
  words of whoever refused, the account to reconnect, the files or what looks like a secret, the conversation the
  sandbox handed it to (`agents show <id>`), and a pull request's link where versions go through one. `--json` prints
  the daemon's answer whole.
- `backup now [--repo <repo>]` saves what is unsaved in the main tree and starts sending every repository, or the one
  named, without the quiet moment the sandbox would wait for; it answers at once. `--wait` follows it until nothing is
  waiting or going, at most 10 minutes, and prints the verdict: exit 0 when everything named is backed up or nothing
  more can go, 1 on a problem, 3 when still going at the deadline; 2 is an error, said on stdout.

In a hands-off sandbox this is the whole of an agent's part in backing up: never `git push` from your own checkout,
which is refused there; say the work goes as your turn ends. A conversation the sandbox handed a backup problem to
works in the shared workspace and sends with `backup now --repo <repo> --wait`, which passes the same checks every
backup does. Letting go of what the secret check held is a person's call, in the Changes view, and no command here
makes it (`land-save-rebuild.md`, "Hands-off").
