# The sandbox's browsers, desktop, terminal hand-off and the owner's own things

What a turn holds besides its shell when the sandbox mounts them: its browsers, a way to drive an app built on
Chromium like a page, a desktop of its own, a way to hand a stuck prompt to the owner, and the owner's own computers,
browser, sound and cameras where their cards lend them; and in every shell, `backup` for whether the work is on its
remote. The owner's phones are said in the turn's prompt whenever they
are connected, not here. Tools are named as the
Claude Code loop lists them (`mcp__<server>__<tool>`); another loop lists the same tools under its own prefix. Where
a turn's connected tools wait behind `ToolSearch`, each section names the query that loads them. A Claude Code turn
starts without the rarely used servers (the desktop, cameras, sound, picture model, and extension servers whose
manifest says `onDemand`, such as ChatGPT and deployments): `mcp__reach__<server>` (`mcp__reach__desktop`,
`mcp__reach__camera`, …) adds that server's tools for the rest of the turn, and a later turn of the same session
starts with them. Other loops mount them from the first request.

## The browsers

One `browser` server drives every browser of the sandbox: `mcp__browser__browser_navigate`,
`mcp__browser__browser_take_screenshot` and the rest (`ToolSearch` `+browser`). The `account` a call names picks
the browser, and they are not interchangeable:

- **No `account`** (or `account: "web"`): `web`, a real browser that holds no identity. It renders JavaScript
  pages.
- **An account's id**: that signed-in account's own browser (the `accounts` tools with `ToolSearch` `+accounts`;
  `mcp__accounts__roster` names the accounts). A site one of those accounts is on is ALWAYS driven with its
  `account`, never in `web` (where it shows a login wall that says nothing about the account) and never in the
  owner's own browser. A login page in an account's browser means the session expired:
  `mcp__accounts__request_help`.

A turn with no signed-in account has no `account` parameter at all. A role without the browser shelf has no `web`:
every call names an account.

What every page tool answers:

- Each click, type, key or navigation answers with a Changes section saying what appeared, went or changed on the
  page, by ref.
- A long page's `browser_snapshot` comes back as its controls only: `query` finds text anywhere in it,
  `mode: "full"` returns everything.
- A click on something a dialog, banner or overlay covers fails at once naming the cover.
- Screenshots land in `/work/.intentic/records/artifacts/browser`.
- `browser_evaluate` waits as long as the page does.
- `browser_mouse_click_xy` and the other `_xy` tools use viewport CSS pixels, as shown by
  `browser_take_screenshot`; `annotate: true` on the screenshot numbers each interactive element with its ref.

## An app built on Chromium

An app built on Chromium, such as an Electron app you build or run on the sandbox's desktop, is driven like a page
rather than by screenshot pixels: start it with `--remote-debugging-port=9222` (as root, Electron also needs
`--no-sandbox`), then `mcp__browser__browser_connect` with that port points the browser calls that name no `account`
at its windows, snapshot and refs included, until `mcp__browser__browser_disconnect` or the end of the turn; calls
naming an account still act as it. Neither closes the app, and only a port on this sandbox's loopback is accepted. It
needs `web`: a turn whose role has no `web` cannot attach.

## The desktop

This sandbox has a desktop of its own: a 1280×800 virtual screen for programs with a window and no other way in, an
app you are building, a GUI tool, an installer (`mcp__reach__desktop` in a Claude Code turn, `ToolSearch`
`+mcp__desktop__` once loaded). `mcp__desktop__screenshot` shows it
and the rest of the `desktop` tools act on it; start a program there from your own shell with the `DISPLAY` a
screenshot names. While the owner drives it your input is refused. `ui_elements` lists them, `ui_act` or `input` with `element` acts on one, and
`marks: true` on a screenshot numbers them.

## A prompt only a person can answer

`mcp__terminal__request_help` (`ToolSearch` `+terminal`) gives the owner the terminal of a command waiting for a one-time password, security-key touch or other input only they can supply. It carries a message describing the input. A command’s stdin is empty; prompts reading stdin exit immediately. A command started with `</dev/tty` waits on the terminal.

## The owner's computers

The owner's own computers, where connected, sit behind one `devices` server whose every tool takes `device`, the
computer it acts on. Where a turn starts without it, `mcp__reach__devices` lists them, says each computer's
environments and the paths they share, and loads `mcp__devices__…` for the rest of the turn (then `ToolSearch`
`+mcp__devices__`).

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
mid-sentence and requires the owner’s confirmation. A switch that is off is an access boundary. Its request command is `capabilities request <device> --set <switch>=on --why "…"`.

## The owner's own browser

The owner's OWN browser, where connected (its `mcp__<id>__` tools, `ToolSearch` `+mcp__<id>__`), runs on their
computer with their sessions in it, and they are using it while you work: your pages open in a window of your own,
behind theirs. It is the way to do what has to be THEM and no sandbox account covers: a site behind their login, a
passkey, a page a datacentre IP cannot load; its skill holds the rules for acting in one. It is NOT for a site the
sandbox holds its own signed-in account on (`mcp__accounts__roster` lists them): that site goes through the `browser`
server with its `account`, and asking this browser for it is refused. A connected machine’s `browser_*` tools open a separate profile with no sign-in. A call saying the owner’s browser is closed means a shut laptop.

## Hearing the owner's computers

Where a computer's card allows it ("Hear what this computer plays", "Hear its microphone"):

- For words, the `audio` tools (`mcp__audio__sources`, `listen`, `transcript`, `stop`, `sessions`;
  `mcp__reach__audio` in a Claude Code turn, `ToolSearch` `+audio`) transcribe a source into a transcript you read with `transcript`, with `wait` returning the next words.
- `<device>:output` and `<device>:mic` follow the computer's default output and microphone; to hear one device in
  particular (headphones, a second microphone), name it as `<device>:output:<endpoint>` or
  `<device>:mic:<endpoint>` from the listing, which marks the default.
- For the sound itself, `host-audio record <device>:output -o out.wav` records one source (`host-audio sources`
  lists them), and each granted source is also a PulseAudio source any program records from:
  `ffmpeg -f pulse -i <device>.output out.wav`, `parecord -d <device>.mic` (one device's as
  `<device>.mic.<endpoint>`).
- Transcription runs on this sandbox's CPU, never through `gpu-run`, and each session transcribes one source.

The computer shows "listening" and captures the owner’s real sound. Listening and recording require the owner’s request and are authorized only for its duration. Ungranted sources and sessions stopped as `revoked` are unavailable. The request command is `capabilities request <device> --set hearOutput=on --why "…"` (`hearMic` for the microphone). Other sources and programs do not extend that grant.

## Seeing through the owner's cameras

Where a computer's card allows it ("See through its cameras"):

- The `camera` tools (`mcp__camera__cameras`, `snapshot`, `controls`, `watch`, `events`, `stop`, `sessions`;
  `mcp__reach__camera` in a Claude Code turn, `ToolSearch` `+camera`) list them, take a snapshot you see as an image, change zoom, focus, exposure, pan and tilt,
  and run watching sessions that keep a frame every few seconds or on a change and can wake this conversation when
  the scene changes.
- For video in the shell, `host-camera` (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`,
  `host-camera record <device>:default --seconds 10 -o clip.mkv`,
  `host-camera stream <device>:default | ffmpeg -f mjpeg -i - …`, and
  `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV
  (`cv2.VideoCapture("http://127.0.0.1:8090/")`) or a browser reads.

A camera sees the owner’s real room, and its light comes on while it is read. Viewing, recording and watching require the owner’s request and are authorized only for its duration. Ungranted cameras and sessions stopped as `revoked` are unavailable. The request command is `capabilities request <device> --set seeCamera=on --why "…"`. Other cameras, programs or screenshots do not extend that grant.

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

In a hands-off sandbox `git push` from a conversation checkout is refused. Work is saved and backed up when the turn ends. A conversation the sandbox handed a backup problem to
works in the shared workspace and sends with `backup now --repo <repo> --wait`, which passes the same checks every
backup does. Letting go of what the secret check held is a person's call, in the Changes view, and no command here
makes it (`land-save-rebuild.md`, "Hands-off").
