# The sandbox's browsers, desktop, terminal hand-off and the owner's own things

What a turn holds besides its shell where the sandbox mounts them: its browsers, a way to drive an app built on
Chromium like a page, a desktop of its own, a way to hand a stuck prompt to the owner, and the owner's own computers,
browser, sound and cameras where their cards lend them. The owner's phones are described in the turn's prompt while
connected. Tools are named as the Claude Code loop lists them (`mcp__<server>__<tool>`). Another engine lists the same
tools under its own prefix. Where connected tools wait behind `ToolSearch`, each section names the query. A Claude Code
turn starts without the rarely used servers (desktop, cameras, sound, the picture model, and extension servers marked
`onDemand`, such as ChatGPT, deployments and the inbox): `mcp__reach__<server>` (`mcp__reach__desktop`,
`mcp__reach__camera`, …) adds one for the rest of the turn, and a later turn of the same session starts with it. Other
engines mount them from the start.

## The browsers

One `browser` server drives every browser of the sandbox: `mcp__browser__browser_navigate`,
`mcp__browser__browser_take_screenshot` and the rest (`ToolSearch` `+browser`). The `account` a call names picks the
browser:

- **No `account`** (or `account: "web"`): `web`, a real browser that holds no identity and renders JavaScript pages.
- **An account's id**: that signed-in account's own browser (`mcp__accounts__roster`, loaded with `ToolSearch`
  `+accounts`, names them). A site one of those accounts is on is ALWAYS driven with its `account`, never in `web`
  (where a login wall says nothing about the account) and never in the owner's own browser. A login page in an account's
  browser means its session expired: `mcp__accounts__request_help`.
- **An account opens in one browser at a time.** Where another conversation has it, a call waits up to 40 seconds, then
  answers with whose it is. It passes on once unused for 2 minutes, and at once on that conversation's `browser_close`:
  close an account you are done with, above all before handing its task to a subagent. Never end another conversation's
  browser process.
- **A browser unused for 10 minutes is closed** (2 when the sandbox is short of memory), and so is one whose window a
  person closes. The next call opens a new one and says why; an account is still signed in, its open pages and anything
  typed into them are gone. A page left at work on its own (a long upload, a soak test) needs a call now and then.

A turn with no signed-in account has no `account` parameter. A role without the **Web** shelf has no `web`: every call
names an account.

- Each click, type, key or navigation answers with a Changes section saying what appeared, went or changed, by ref.
- A long page's `browser_snapshot` returns its controls only: `query` finds text anywhere in it, `mode: "full"`
  returns everything.
- A click on something a dialog, banner or overlay covers fails at once, naming the cover.
- Screenshots land in `/work/.intentic/records/artifacts/browser`. `browser_evaluate` waits as long as the page does.
- `browser_mouse_click_xy` and the other `_xy` tools use viewport CSS pixels as `browser_take_screenshot` shows them.
  `annotate: true` on a screenshot numbers each interactive element with its ref.
- A dev build's WebMCP tools are called with `browser_webmcp_call` in `web`.

## An app built on Chromium

An Electron app you build or run on the sandbox's desktop is driven like a page: start it with
`--remote-debugging-port=9222` (as root, Electron also needs `--no-sandbox`), then `mcp__browser__browser_connect`
with that port points the calls that name no `account` at its windows, snapshot and refs included, until
`mcp__browser__browser_disconnect` or the end of the turn. Calls naming an account still act as it. Neither closes the
app. Only a port on this sandbox's loopback is accepted. It needs `web`.

## The desktop

A 1280×800 virtual screen for programs with a window and no other way in (an app you are building, a GUI tool, an
installer): `mcp__reach__desktop` in a Claude Code turn, then `ToolSearch` `+mcp__desktop__`.
`mcp__desktop__screenshot` shows it and the rest of the `desktop` tools act on it. Start a program there with the
`DISPLAY` a screenshot names. `ui_elements` lists a window's controls by ref, `ui_act` or `input` with `element` acts on
one, and `marks: true` on a screenshot numbers them. While the owner drives it your input is refused.

## A prompt only a person can answer

`mcp__terminal__request_help` (`ToolSearch` `+terminal`) hands the owner the terminal of a command waiting for a
one-time password, a security-key touch or a confirmation you cannot give, with what needs typing. A command's stdin
is empty, so a prompt reading stdin exits at once. One started with `</dev/tty` waits for the owner.

## The owner's computers

The owner's connected computers sit behind one `devices` server whose every tool takes `device`. Where a turn starts
without it, `mcp__reach__devices` lists them with their environments and loads `mcp__devices__…` for the rest of the
turn (then `ToolSearch` `+mcp__devices__`).

- `run_command` takes a working directory and a deadline of up to ten minutes. `read_file` / `write_file` /
  `list_dir` reach that machine's tree.
- `devices copy <from> <to>` moves a file or folder between this sandbox and one of them without its bytes passing
  through you (one side written `<device>:<path>`). Never `docker cp`.
- `devices exec <device> -- <command>` builds or tests this checkout there in a mirror kept in step (changed files
  only, results back with `--fetch`). `gpu-run --on <device>` for its GPU.
- `list_sandboxes`, `manage_sandbox`, `swap_sandbox`, `reshape_sandbox` and `sandbox_logs` act on this sandbox's own
  container. `inspect_sandbox` reads another sandbox's conversations and logs there, never `docker exec`.
- What they lend this sandbox natively (a GPU, a screen, their sound, their cameras) and the switch each needs:
  `host-capabilities --all`.
- A Windows computer with WSL is ONE computer with several environments. `run_command`'s `in` picks the side: omitted
  is the metal, `in: "wsl:<distro>"` a distro, and `in: "windows"` from inside a distro runs PowerShell on the Windows
  side. One Docker engine serves them all, and the same files have two names (`C:\Users\<you>` is `/mnt/c/Users/<you>`
  from a distro).

Anything that restarts, updates, rebuilds or removes THIS sandbox ends your own turn and needs the owner's yes. A switch
that is off is the owner's decision: `capabilities request <device> --set <switch>=on --why "…"` asks for it.

## The owner's own browser

Where connected (its `mcp__<id>__` tools, `ToolSearch` `+mcp__<id>__`), it runs on their computer with their sessions,
while they use it: your pages open in a window of your own, behind theirs. It is for what has to be THEM and no
sandbox account covers: a site behind their login, a passkey, a page a datacentre IP cannot load. Its skill holds the
rules. A site the sandbox holds an account on (`mcp__accounts__roster`) goes through the `browser` server with that
`account`, and asking this browser for it is refused. A connected machine's own `browser_*` tools open a separate
profile signed into nothing, except on Intentic OS, where they work in the owner's own Intentic Browser. A closed-browser answer means it is unreachable.

## Hearing the owner's computers

Where a computer's card allows it ("Hear what this computer plays", "Hear its microphone"):

- The `audio` tools (`mcp__audio__sources`, `listen`, `transcript`, `stop` and `sessions`, loaded by
  `mcp__reach__audio`) transcribe one source per session into a transcript `transcript` reads, `wait` returning the
  next words. Transcription runs on this sandbox's CPU, never through `gpu-run`.
- `<device>:output` and `<device>:mic` follow the default output and microphone. One device in particular is
  `<device>:output:<endpoint>` or `<device>:mic:<endpoint>` from the listing.
- The sound itself: `host-audio record <device>:output -o out.wav` (`host-audio sources` lists them), or any program
  through PulseAudio: `ffmpeg -f pulse -i <device>.output out.wav`, `parecord -d <device>.mic`
  (`<device>.mic.<endpoint>` for one device).

The computer shows "listening" and hears the owner's real sound: listening and recording need the owner's request and
last only for it. An ungranted source, or a session stopped as `revoked`, is the owner's decision:
`capabilities request <device> --set hearOutput=on --why "…"` (`hearMic` for the microphone). Other sources and programs
do not extend that grant.

## Seeing through the owner's cameras

Where a computer's card allows it ("See through its cameras"):

- The `camera` tools (`mcp__camera__cameras`, `snapshot`, `controls`, `watch`, `events`, `stop` and `sessions`,
  loaded by `mcp__reach__camera`) list cameras, take a snapshot you see, change zoom, focus, exposure,
  pan and tilt, and run watching sessions that keep a frame every few seconds or on a change and can wake this
  conversation.
- In the shell, `host-camera` (`host-camera list`): `host-camera snap <device>:default -o shot.jpg`,
  `host-camera record <device>:default --seconds 10 -o clip.mkv`, `host-camera stream <device>:default | ffmpeg -f
  mjpeg -i - …`, and `host-camera serve <device>:default --port 8090` for a local MJPEG server OpenCV
  (`cv2.VideoCapture("http://127.0.0.1:8090/")`) or a browser reads.

A camera sees the owner's real room and its light comes on while anything reads it: viewing, recording and watching
need the owner's request and last only for it. An ungranted camera, or a session stopped as `revoked`, is the owner's
decision: `capabilities request <device> --set seeCamera=on --why "…"`. Other cameras, programs or screenshots do not
extend that grant.
