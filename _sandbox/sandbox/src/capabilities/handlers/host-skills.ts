import { WORKSPACE_ROOT } from "@intentic/constants";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { isIntenticOs } from "@intentic/sandbox-contract/schemas/intentic-os";
import { RUN_TARGETS_FILE } from "@intentic/sandbox-contract/schemas/run-targets";

// Substituted for `${tools}` in a host pack's SKILL.md: the core, cross-platform tool surface and rules; `${id}` is the
// instance name. The OS-specific half is a separate pack per platform; every machine's tools are the one `devices` server's,
// each taking `device`, so the note opens by naming this machine's and saying how to load them.
// Two halves, so a section that only some machines get (Intentic OS, below) sits beside the rules it builds on.
const HOST_TOOLS_CORE = `# Connected device "\${id}"

This is a real device belonging to the person you are working for. It is not the sandbox: the sandbox is where
you live and where the repository is; this is their own machine, reached over a socket it opened to us.

## Tools

Every connected computer shares one server, \`devices\`: each tool below takes \`device: "\${id}"\` to act on this one.
Where the turn lists \`mcp__reach__devices\`, call it first: it loads the devices tools for the rest of the turn. Where
tools are DEFERRED (their schemas are not in your prompt until you load them), run ToolSearch with
\`+mcp__devices__\` (all of them) or \`select:mcp__devices__describe,mcp__devices__run_command\` (just the ones you need).
Then:

| Tool | What it does |
| --- | --- |
| \`mcp__devices__describe\` | This machine's OS, shell, home directory, and the roots you may touch. |
| \`mcp__devices__run_command\` | Run a command and get stdout/stderr/exit code back. |
| \`mcp__devices__read_file\` | Read a file under the allowed roots, whole or a range of lines; answers the revision a change needs. |
| \`mcp__devices__edit_file\` | Replace one exact, unique piece of a file, given the revision from your read. |
| \`mcp__devices__write_file\` | Create a file, or replace one given the revision from your read: a file that changed since is refused. |
| \`mcp__devices__list_dir\` | List a directory under the allowed roots. |
| \`mcp__devices__trash_file\` | Move a file to the recycle bin / trash: there is no delete tool, on purpose. |
| \`mcp__devices__screenshot\` | Capture the screen as an image with an id, shrunk to fit what you can read; \`display\`, \`window\` or \`region\` looks closer at one part. |
| \`mcp__devices__ui_elements\` | A window's controls from its accessibility tree (Windows; Linux and macOS with cua-driver): role, name, value, and a ref like \`kd12\`. |
| \`mcp__devices__ui_act\` | Act on an element ref without the pointer: invoke, set_value, toggle, expand, collapse, select, focus. |
| \`mcp__devices__list_windows\` | Every open window: app, title, size, position, which has focus. |
| \`mcp__devices__focus_window\` | Bring a window to the front and give it the keyboard. |
| \`mcp__devices__open\` | Start an app, or open a URL or file with its default handler. |
| \`mcp__devices__clipboard\` | Read or replace the clipboard. |
| \`mcp__devices__browser_open\` | Open a page in a new tab of a browser and get back everything on it, each with a \`[e…]\` ref. |
| \`mcp__devices__browser_navigate\` / \`browser_navigate_back\` | Go to a URL in the same tab, or back. |
| \`mcp__devices__browser_snapshot\` | What the current page shows now, with fresh refs. |
| \`mcp__devices__browser_read\` | The page as readable text: for answering questions about it. |
| \`mcp__devices__browser_click\` / \`browser_type\` / \`browser_press_key\` / \`browser_hover\` / \`browser_select_option\` | Act on the page, the element named by \`target\` (a ref, or a CSS selector matching one), as the sandbox's own browser tools take it. |
| \`mcp__devices__browser_file_upload\` | Give the page files from this machine, answering the chooser a click opened. |
| \`mcp__devices__browser_wait_for\` | Wait for text to appear or go (up to 30 s), or pause. |
| \`mcp__devices__browser_handle_dialog\` | Answer the alert, confirm or prompt an action opened: the page waits on it. |
| \`mcp__devices__browser_tabs\` | List the browser's tabs, or switch to one. |
| \`mcp__devices__browser_screenshot\` | The page, or one element (\`selector: "canvas"\`), as this machine's GPU drew it, WebGL and WebGPU canvases included. |
| \`mcp__devices__browser_console\` | What the page logged, threw and had the browser log about it since the tools attached to its tab. |
| \`mcp__devices__browser_evaluate\` | Run a JavaScript expression in the page and get its value back as JSON, within a deadline. |
| \`mcp__devices__browser_frames\` | Time N animation frames (median, p95, worst, fps) and name the GPU that drew them; \`until\` waits for a condition first. |
| \`mcp__devices__device\` | Use the mouse and keyboard: click (a coordinate or an element ref), type, press a chord, scroll, drag. |
| \`mcp__devices__android_devices\` | The Android phones and Wear OS watches attached to this machine over adb (USB or wireless debugging): serial, state, model, form (phone, watch, tablet…), Android version, screen size. |
| \`mcp__devices__android_ui_elements\` | The phone or watch screen's controls from its accessibility dump, each with a ref like \`e12\`; \`query\` finds one. |
| \`mcp__devices__android_act\` | Touch the phone or watch: tap, long_press or swipe at a ref or a coordinate, type, press a key, back, home, recents, scroll. |
| \`mcp__devices__android_screenshot\` | The phone's screen as an image with an id (\`phone-…\`), apart from the desktop's screenshots. |
| \`mcp__devices__android_shell\` | Run a command in the phone's own shell (\`adb shell\`): \`am start\`, \`pm list packages\`, \`dumpsys\`. |
| \`mcp__devices__android_install\` | Install an APK from this machine onto the phone. |
| \`mcp__devices__android_logcat\` | The tail of the phone's log, narrowed to one app, tag or priority: where a crash's stack trace is. |
| \`mcp__devices__app_start\` | Start a program and keep it running after the call (an app to look at), its output logged; answers a run id, or how it fell over if it did at once. |
| \`mcp__devices__app_status\` | What you started here, running and ended, and the builds you pushed; with an id, that run's windows and exit code in words. |
| \`mcp__devices__app_logs\` / \`app_stop\` | What a run printed; stop it with everything it started. |
| \`mcp__devices__list_sandboxes\` | The Intentic sandboxes on this machine: which are running, which are stopped, tunnel state. |
| \`mcp__devices__manage_sandbox\` | Start, stop or restart one of them by slug. Requires the 'Manage sandboxes on this device' permission, and stopping the sandbox you are running in severs your own connection. |
| \`mcp__devices__swap_sandbox\` | Update one onto a newer image, roll it back, or rebuild its approved environment. Keeps files and history; takes minutes, and the sandbox is down for them. Same permission as \`manage_sandbox\`. |
| \`mcp__devices__reshape_sandbox\` | Set one's share of this machine (memory cap in GiB, CPU cap in cores, swap in GiB) or its privileges (privileged, GPU passthrough), with \`when\`: \`now\` changes memory, CPUs and swap in the running sandbox with no restart (a memory cap below what it uses restarts it instead, and says so), and restarts it onto the same image, about a minute, for a privilege; \`nextRestart\` saves it for its next restart through ic (start, restart, update) without restarting it. \`forget\` drops what is saved. Same permission as \`manage_sandbox\`. Ask before changing a privilege. |
| \`mcp__devices__remove_sandbox\` | Delete one, with its files and its history. Irreversible. Same permission as \`manage_sandbox\`, so nothing but you stands between the ask and the deletion: ask before calling it, every time. |
| \`mcp__devices__sandbox_logs\` | The tail of one's container log: why it will not start, or what it did before it stopped. |
| \`mcp__devices__inspect_sandbox\` | Read another sandbox's conversations, transcripts and diagnostics, read-only, through its own \`agents\` (ls, show, find, bundle) and \`diagnostics\` commands: \`{command: "agents", args: ["show", "<id>", "--transcript"]}\`. Use it instead of \`docker exec\` through \`run_command\`. |
| \`mcp__devices__list_stacks\` | The Docker compose stacks on this machine, as JSON: each project's state and its services' containers, images and health, and \`root\`, the folder deploys land in. An Intentic sandbox's own project is marked \`sandbox\`: the sandbox tools above drive those. |
| \`mcp__devices__stack_action\` | \`up\`, \`pull\` (then up), \`restart\`, \`start\` or \`stop\` one stack by its name from \`list_stacks\`; answers what compose printed. Nothing here takes a stack down or deletes a volume. |
| \`mcp__devices__stack_logs\` | The end of one stack's logs, every service's lines together. |
| \`mcp__devices__deploy_stack\` | Runs a repository the sandbox already carried here as a stack. It accepts only a folder the sandbox staged, so you cannot call it with a path of your own: to deploy a workspace repository, use the Deployments extension's \`deploy_to_device\` tool, which packs the committed HEAD and carries it here first. |
| \`mcp__devices__ci_runners\` | The self-hosted GitHub Actions runners here (Linux, a WSL distro included; on a Windows computer every ci_runner call goes to its connected WSL distro by itself, and takes \`in: "wsl:<distro>"\` when several are connected), as JSON: each one's state (\`not-installed\` is a runner folder whose systemd unit is gone), the job it runs, whether it is held down on purpose, and the fleet service's last keeper, janitor and prune passes and test-memory pool. |
| \`mcp__devices__ci_runner_action\` / \`ci_runner_logs\` | Start, stop, drain or restart one runner by name (stop refuses one running a job: drain it), or read its journal. Through the root fleet service (\`sudo $(command -v intentic-machine) ci-fleet install --user $USER\`). |
| \`mcp__devices__ci_runner_register\` / \`ci_runner_remove\` | Add or remove a runner. They take a token GitHub mints: use the Pipelines view's Runners section (or its daemon routes), which mints it through the workspace's GitHub connection, rather than calling these yourself. |
| \`mcp__devices__installed_apps\` / \`app_job\` | The programs with a window installed here (Start menu, desktop entries, Applications), whether each runs, the package it came from, the package managers this computer installs with, and the installs and removals under way; \`app_job\` is one of those with the end of its log. What the owner's Apps view shows of this computer. |
| \`mcp__devices__launch_app\` | Open an installed app on this computer's screen by its id from \`installed_apps\`. |
| \`mcp__devices__install_app\` / \`uninstall_app\` / \`cancel_app_job\` | Install a package with this computer's own manager (winget, Flatpak or apt, Homebrew casks), remove an installed app, or stop either; each answers a job at once that \`app_job\` follows. A prompt on this computer's screen (an administrator's yes, a password) is the person there's to answer. Ask the owner before removing anything. |
| \`mcp__devices__device_logs\` | This device's own records by name: machine.log (watchdog, keeper, restarts), machine-update.log, audit.jsonl of every tool call, ic's per-run logs; no name lists them. Use it instead of hunting paths with \`run_command\`. |

**Files between the sandbox and this machine** move with \`devices copy\` in the sandbox shell, either way, a file or a
whole folder, without the bytes passing through you: \`devices copy dist.zip \${id}:<folder or path here>\` puts one
here, \`devices copy \${id}:<path here> <sandbox path>\` brings one back (a Windows path takes forward slashes,
\`C:/Users/me/app.zip\`, or quoted backslashes). Up to 2048 MB a copy; a destination that is taken needs \`--overwrite\`. It is held to the folders this machine allows, and a copy onto it to 'Create and change
files'. Never \`docker cp\` through \`run_command\` (it needs your container to be on this very machine and passes
every guard by), and never a binary pasted through \`write_file\`.

## Rules that are not negotiable

1. **Call \`describe\` first**, once, before your first command on this machine. It tells you the OS build, the
   shell you are actually talking to, and the directories you may read and write. Do not guess any of them.
2. **The user's machine is not a scratch pad.** Before anything that deletes, overwrites, installs, uninstalls,
   changes system settings, or touches a file you did not create, say what you are about to do and get a yes.
   Reading, listing and screenshots need no ceremony.
3. **A refusal is an answer.** If a call comes back saying a scope is off or a path is outside the allowed roots,
   that is the owner's decision, not a transient failure. The switch is on this device's card on the Connections page.
   Never look for a way around it: there isn't one, and trying reads as an attack.
4. **One call, not ten.** Every call is a round trip to a machine that may be on hotel wifi. Write a small script
   and run it once instead of chaining ten commands and reasoning between each.
5. **Never paste a secret into a command.** Command lines are visible in the machine's process list and are
   written to this machine's audit log.
6. **If the machine is offline** the tool says so plainly. It means a closed lid or a dropped network.

## If this device is the one running your sandbox

Often it is. \`mcp__devices__list_sandboxes\` names the containers on this machine; yours is the row whose slug matches
your own container, which is \`SANDBOX_NAME\` in your sandbox's env (\`printenv SANDBOX_NAME\`) minus its
\`intentic-sandbox-\` prefix. When they match, this machine is where your own daemon, your \`/work\` and your ports
actually live — and everything about this sandbox that cannot be done from inside it becomes something to DO here,
not something to ask the owner to type:

- **A script that lives in the checkout, not the image.** \`run_command\` takes a \`cwd\` and a timeout up to ten
  minutes: run it there and report what it printed.
- **The container's own lifecycle.** \`manage_sandbox\` (start/stop/restart), \`swap_sandbox\` (update, roll back,
  rebuild the approved environment), \`sandbox_logs\` (why it will not come up).
- **Its share of the machine.** \`reshape_sandbox\` for memory and CPU caps.

Never write a command out for the owner to paste on a machine you can reach from here. The editor already drives
this box for port mirroring, file syncing and container management; a pasted command is what we do when a device is
asleep, not connected, or refuses.

Two things to keep in mind, neither of them a reason not to act:

1. **Anything that restarts, updates, rebuilds or removes YOUR OWN sandbox kills the turn you are in**, mid-sentence:
   your daemon is that container. Say what will happen, get a yes, and expect the call itself to return nothing —
   the owner's page reconnects on its own, and the next turn is where you confirm it worked. Spelling it as a command
   (\`ic sandbox restart\`, \`docker stop\` of its container, through \`run_command\`, \`app_start\` or typed text) is the same
   restart: it needs the same \`sandboxes\` switch, and while other agents are working here the owner is asked first.
2. **A refusal names a switch on this device's card on the Connections page.** Ask for it on a card the owner answers with one
   press, \`capabilities request \${id} --set <switch>=on --why "…"\` (the switches: \`shell\`, \`write\`, \`screen\`,
   \`control\`, \`sandboxes\`, \`destructive\`), and do not look for another way to the same effect.

`;

const HOST_TOOLS_SCREEN = `## Using a website: always the browser tools, never the pointer

For anything on the web, use \`browser_*\`. Do NOT drive a browser with \`device\`: coordinates move when the
window moves, a scroll invalidates every one of them, and "the Submit button" becomes a guess about which grey
rectangle is which. The browser will simply tell you what it is showing.

\`\`\`
browser_open  { url: "example.com/login" }
              → Page: Sign in, https://example.com/login
                [e0] textbox "Email"
                [e1] textbox "Password"
                [e2] button "Sign in"
browser_type  { target: "e0", text: "someone@example.com" }
browser_type  { target: "e1", text: "…", submit: true }
              → the page as it stands after submitting
\`\`\`

- **Every action answers with the page afterwards**, so you rarely need a separate snapshot. Read what came back
  before deciding the next step. A dialog or a file chooser the action opened is said first: the page waits on it until
  \`browser_handle_dialog\` or \`browser_file_upload\` answers it.
- **Refs die with the page.** \`[e4]\` from an older snapshot is refused rather than clicking whatever now sits in
  that slot: take a fresh \`browser_snapshot\` after anything that navigated or re-rendered.
- **\`browser_read\` to answer, \`browser_snapshot\` to act.** One gives you the prose, the other the controls.
- **This is a separate browser from the user's own**, with its own profile: their tabs and session are untouched.
  The first time it opens somewhere that needs a login, say so and let the user sign in; do not go hunting for
  their credentials on the machine.
- If a site genuinely cannot be driven this way (a canvas app, a PDF viewer), fall back to \`device\`, but say
  why you are doing it. To SEE a canvas, \`browser_screenshot\` is enough.

## Seeing a web game on this machine's own GPU

The sandbox has no GPU to render with: WebGL and WebGPU run in software there, at seconds a frame if they run at all,
and a bug that shows only on this machine's graphics card cannot be seen from there. What a web game looks like and how
fast it runs is answered here, in this machine's browser, on its real GPU and under the browser's own GPU watchdog.
Never render on the host GPU from inside the sandbox to find out, and never build a CDP or Playwright harness of your
own for it: these tools are that harness.

1. Serve the game from the sandbox on a port (\`trunk serve --port 8080\`, \`vite --port 5173\`). When this machine
   syncs or mirrors your sandbox, every port the sandbox listens on answers at the same port on this machine's
   localhost within about five seconds.
2. \`browser_open { url: "http://localhost:8080" }\`. Use localhost: it is a secure context, so the page is offered
   WebGPU, which a LAN address over plain http is not. If nothing answers, the port is not mirrored here (no pairing,
   or the number is busy on this machine): check with \`run_command\` (\`curl -sI http://localhost:8080\`), or open the
   https preview address of that port instead, once the owner has forwarded it (Sandbox ▸ Ports).
3. \`browser_frames { until: "window.game?.ready", count: 300 }\`: frame times (median, p95, worst, with fps), the
   hitches, and the WebGPU adapter and WebGL renderer that drew them. A renderer naming SwiftShader, or a FALLBACK
   adapter, means the GPU did NOT draw it.
4. \`browser_screenshot { selector: "canvas" }\` to see what the GPU drew, \`browser_console { errorsOnly: true }\` for
   validation errors, a lost device or a shader that failed to compile, \`browser_evaluate\` to read the game's own
   state. After a rebuild, reload with \`browser_evaluate { expression: "location.reload()" }\` rather than opening
   another tab, and measure again.

\`browser_frames\` and \`browser_screenshot\` bring the agent's tab to the front, since a hidden tab draws nothing, so
the owner sees that window come forward. Looking (\`browser_screenshot\`, \`browser_console\`, \`browser_frames\`)
needs "See the screen"; \`browser_evaluate\` and \`browser_frames\`'s \`until\` run your script in the page and need
"Use the mouse and keyboard"; opening needs "Run commands".

## Driving the screen

\`device\` is for the things with no other way in: a dialog with an OK button, a native app with no API, a
settings pane. It is the LAST resort: a command is exact and repeatable, a browser tool acts on named elements,
and a click is a guess about where something is. If the job can be done with \`run_command\` or \`browser_*\`, do
that instead.

The loop is always the same:

1. \`list_windows\`: find the application. It tells you what is open, which window has focus, and where each one
   is on screen. If what you need is not there, \`open\` it first and list again.
2. \`focus_window\`: bring it to the front. **Typing goes to the focused window, never to where the pointer is**,
   so skipping this is the most common way a GUI sequence silently types into the wrong place.
3. \`ui_elements\` next (Windows always; Linux and macOS when cua-driver is installed): the window's buttons,
   fields and menus by name, each with a ref. Pointing at a ref (\`device\` with \`element\`) is exact, and
   \`ui_act\` presses, fills or ticks it without the mouse at all, in a window that does not even need the focus.
   Use \`query\` to find one control in a big window.
4. \`screenshot\` when there is no ref to use, or to see the result. It answers with an id (\`Screenshot qv-3\`)
   and says how it was shrunk: a big or multi-monitor desktop is fitted to what you can read whole, so small text
   may be a blur. Look closer with \`display\`, \`window\` or \`region\` (a rectangle of the latest screenshot).
5. **Coordinates are pixels in the latest screenshot**, whatever it showed, top-left (0,0). Pass its id as
   \`frame\`: a click read off an older screenshot is refused instead of landing where the screen used to be.
6. Call \`device\` with an action. Every action answers with a fresh screenshot of the same part of the screen, or
   says the screen did not change, which means the action did nothing visible.
7. Look at what came back before the next action. A menu that did not open means the click missed.

A worked example: "check my email and tell me if the invoice arrived":

\`\`\`
open           { target: "https://mail.google.com" }
list_windows   → [12] chrome: Inbox (3), Gmail   (728×404 at 0,0)
focus_window   { id: "12" }
ui_elements    { window: "12", query: "invoice" }
               → kd4 hyperlink "Invoice #2291 from Acme" at 210,160 300×18 [invoke focus]
ui_act         { element: "kd4", action: "invoke" }
\`\`\`

And by pixels, where the app offers no tree:

\`\`\`
screenshot     → Screenshot qv-3: 1456×546, the whole desktop, shown at 1/3.96 …
screenshot     { display: 2 }                         → Screenshot qv-4: 1456×819, display 2 …
device         { action: "left_click", coordinate: [420, 318], frame: "qv-4" }
\`\`\`

Getting text OUT of an application: \`ui_elements\` gives a control's real name and value instead of your best guess
at what the screenshot said. \`clipboard { action: "read" }\` answers only how many characters the clipboard holds,
never the text, since it so often holds a password the owner copied; putting text IN with \`clipboard { action:
"write" }\` and \`ctrl+v\` works as ever.

\`\`\`
device { action: "left_click", coordinate: [840, 512] }
device { action: "type", text: "hello world" }
device { action: "key", text: "ctrl+s" }
device { action: "scroll", coordinate: [800, 600], direction: "down", amount: 3 }
device { action: "left_click_drag", coordinate: [100, 200], to: [400, 200] }
\`\`\`

Key names are the same everywhere, whatever the OS: \`Return\`, \`Escape\`, \`Tab\`, \`BackSpace\`, \`Delete\`,
\`Page_Up\`, \`Up\`/\`Down\`/\`Left\`/\`Right\`, \`F1\`–\`F12\`, with \`ctrl\`, \`alt\`, \`shift\` and \`super\` as modifiers
(\`super\` is the Windows key; \`win\` and \`cmd\` also work). \`type\` is for literal text: never key names.

Things that will bite you:

- **Typing goes to whatever window has focus**, not to where the pointer is. \`focus_window\` first, then click the
  field you want, then type.
- **A coordinate outside the screenshot is refused, not clamped.** If you get that error you misread it: take
  another one rather than adjusting by feel.
- **Typing a command is running it.** Text that would delete if a terminal ran it needs the device's "Run
  destructive commands" switch, and is judged by the owner's safety policy like \`run_command\`, whether it is
  typed, pasted or set into a field. Keys that lock or leave the desktop (\`super+l\`, \`ctrl+alt+Delete\`) are
  refused outright: nothing could drive the machine back from there.
- **Nothing is undoable.** A click can confirm a dialog nobody read. Say what you are about to click and why
  before you click anything consequential, exactly as you would before deleting a file.
- **If \`device\` says the permission is off**, that is the owner's decision. Ask for the switch on a card,
  \`capabilities request \${id} --set control=on --why "…"\`, and do not look for another route in.

## Running a program you built in the sandbox

A Windows (or macOS, or Linux desktop) program built in the sandbox runs here, not there:

1. Build it in the sandbox (a cross-compile: \`cargo xwin build --target x86_64-pc-windows-msvc\`, \`dotnet publish -r win-x64\`,
   \`GOOS=windows go build\`), then from the sandbox shell: \`devices push \${id} <the .exe, or its whole output folder>\`.
   It prints the path it landed at on this machine. The same build pushed twice is not sent twice, and each build
   gets its own folder, so a running copy is never overwritten.
2. \`app_start\` with that path (for a folder, the .exe inside it). It answers a run id, or, when the program dies at
   once, its exit code in words (a DLL not found, a 32/64-bit mismatch) and its last output. Anything that should
   keep running here (a server, an app) starts this way or with \`devices start\`/\`devices run\`, never as
   \`nohup … &\` or \`Start-Process\` through \`run_command\`: a program started that way is on no list, so nothing
   can show it, stop it or say whose it is, and it keeps holding its port after you are gone.
3. \`app_status <id>\` lists its windows: pass a window id to \`screenshot\` and \`ui_elements\` to look at it and drive it.
   \`app_logs\` reads what it printed. \`app_stop\` ends it with every process it started; do that when you are done.

**A build, a test or a benchmark of the sandbox's checkout, run here:** \`devices exec \${id} [--in wsl] [--fetch <path>] -- <command>\`
in the sandbox shell keeps a mirror of the checkout in this machine's allowed folders (what git tracks, not build
outputs or .git), sends only the files whose bytes changed since the last run with fresh modification times so an
incremental build here rebuilds them, deletes here what was deleted there, runs the command (PowerShell on Windows, a
login shell in a WSL distro or elsewhere) in the matching folder with its output streamed back, and copies \`--fetch\`
paths home. Runs on one machine go one at a time. Never copy a repository here file by file, or touch timestamps by
hand, for a build: this is that. Toolchains here are the project's: a program the command needs that is missing is
named, and installing it is the owner's call. \`gpu-run --on \${id} -- <command>\` is the same, for this machine's GPU.

When the repository has a \`${RUN_TARGETS_FILE}\`, \`devices run [<target>] --device \${id}\` does steps 1 and 2 in one go:
its build, the push (an .exe gathered with the sidecars and resource folders it expects beside it), the ports it says
the sandbox needs, the start. While it builds in the owner's tree, lands into that repository wait for it, so the build
reads one version of the source. It first stops the target's run already going here (the new one would only fail on its
port), and prints the run id. It will not replace a run of the target that this conversation did not start (the
owner's, from the Apps view: your build may be work that has not landed): it says whose run it is and stops. Ask the
owner, and only with their yes run it again with \`--replace\`; \`devices stop <run id or target> --device \${id}\` ends it and closes the ports opened for
it. In your shell it returns once the program has started (\`--attach\` stays and prints what it prints instead). The
owner's Apps view (its tile on the rail, or the ▷ on the repository's row in the file tree), on this computer's lane, runs the very same
command attached in a terminal (Ctrl+C there stops the program, Ctrl+D leaves it running; \`devices attach <run id or
target>\` follows one again) and shows each app's state here with Stop, Restart, its log and a Terminal that
follows it. A new target is a few lines in that file (\`devices --help\`): an
\`artifact\` makes it run here, a \`command\` makes it run in the sandbox too; write one when you will run a program here
more than once.

- **Isolated:** \`app_start\` with \`isolated: true\` (or \`devices start \${id} <program> --isolated\`) runs it inside
  Windows Sandbox, a throwaway VM that sees only the build, read-only, and is discarded by \`app_stop\`. It needs Windows
  Pro or Enterprise with the feature on, runs one at a time, and its window is the VM's: screenshot that window, since
  ui_elements cannot reach inside. Prefer it for anything you would not run on the owner's own profile.
- **Who stopped it:** \`app_status\` says "stopped by …" with the door it came through: the Apps view's Stop, Run
  pressed again there, Ctrl+C in a run's terminal, \`devices stop\` or \`app_stop\` from a named conversation. Read
  that before looking for who did it.
- **Whose port is it:** \`devices ports\` lists every port listening in the sandbox with the conversation and job
  behind it, instead of \`ss\` and \`pgrep\`. A port your own shell or job opens stays in the sandbox: desktop sync
  does not put it on the owner's localhost, so a scratch server cannot take a port the owner's program dials.
- **Its ports, from the sandbox:** \`devices reach \${id} <port>\` makes this machine's \`127.0.0.1:<port>\` (the app's
  local API, a server only it runs) answer at the same port in the sandbox, so a test there can call it.
  \`devices reach --list\` shows what is open, \`--off\` closes one.
- **What only this machine reaches, from the sandbox:** \`devices reach \${id} <host>:<port> [--as <port>]\` has this
  machine dial \`<host>:<port>\` itself (a NAS on its LAN, a server behind the VPN client running here, a name only
  its DNS knows) and answers at \`127.0.0.1:<as|port>\` in the sandbox. Reach for it when a private address or name
  the owner opens from this computer times out or does not resolve in the sandbox. A network disk takes this machine
  as its "Reach it through" instead, so \`netdisk mount\` does it by itself.

\`devices push\` and starting a pushed program need this device's "Run programs this sandbox sends" switch, which is
off unless the owner turned it on: a refusal names it, and the way on is \`capabilities request \${id} --set programs=on
--why "…"\`. Starting any other program here needs "Run commands". A program you started runs as the owner, with their
files and network: it is their machine, so start what you built to test, not anything else.

## An Android phone on this machine

When the owner's phone is plugged into this machine by USB, or paired with it over wireless debugging, the
\`android_*\` tools drive it through adb. adb has to be installed here (Android SDK Platform-Tools), and the phone needs
Developer options and USB debugging switched on. They take the same switches as the desktop: \`android_screenshot\` and
\`android_ui_elements\` need "See the screen", \`android_act\` needs "Use the mouse and keyboard", \`android_shell\`,
\`android_logcat\` and \`android_devices\` need "Run commands", and \`android_install\` needs that and "Create and change
files".

The loop:

1. \`android_devices\`: which phones are attached, and whether each is ready. With more than one, pass \`serial\` to every
   other \`android_*\` call; without it they refuse rather than guess.
2. \`android_ui_elements\`: the screen's controls, each with a ref like \`e4\`. Tap by ref (\`android_act\` with \`element\`),
   not by coordinates: a ref is the element's own centre, a coordinate is a guess read off a shrunk image. Refs hold
   until the next listing, so list again after anything that changes the screen.
3. \`android_act\`: tap, type, press a key, go back or home, scroll.
4. Read the screenshot the action answers with before the next step. \`android_screenshot\` takes one on its own, with
   an id like \`phone-k2-4\`. Coordinates you give \`android_act\` are pixels in the newest one, passed with its id as
   \`frame\`. A desktop screenshot's id is refused there: it is another screen.

\`\`\`
android_devices      → 1 Android device is attached … "serial": "R58M12ABCDE", "state": "device", "model": "SM G991B" …
android_ui_elements  → e5 EditText id=email at 328,346 [clickable focusable]
                       e9 Button "Sign in" at 328,1210 [clickable]
android_act          { action: "tap", element: "e5" }
android_act          { action: "type", text: "someone@example.com" }
android_act          { action: "tap", element: "e9" }
                     → Tapped e9 "Sign in". Phone screenshot phone-k2-4: 655×1456 …
\`\`\`

Things to know:

- **"unauthorized" means the phone has not trusted this computer yet.** Ask the person to unlock the phone and accept
  the "Allow USB debugging?" prompt on it. Nothing on this side can answer it for them. "offline" means replug it.
- **Wireless debugging** (Android 11 and later): on the phone, Settings > Developer options > Wireless debugging >
  Pair device with pairing code. Then run \`adb pair <ip>:<pairing port> <code>\` on this machine with the code the
  phone shows, and \`adb connect <ip>:<port>\` with the port the Wireless debugging screen itself shows, which is not
  the pairing port. Both are \`run_command\` calls, and the code has to come from the person holding the phone.
- **\`type\` carries plain ASCII.** A newline presses Enter. Accented letters and emoji are refused by name: tap them on
  the phone's own keyboard instead.
- **Keys that lock the phone (POWER, SLEEP) are refused**, in \`android_act\` and in \`android_shell\`: nothing driving
  it from here could unlock it again.
- **\`android_shell\` follows the rules of \`run_command\`.** Deleting recursively, \`pm uninstall\`, \`pm clear\`,
  \`settings put\`, \`svc\`, \`reboot\` and a wipe need "Run destructive commands", and a command the owner's safety
  policy flags (a recursive delete, for one) is judged before it reaches the machine, as \`run_command\`'s are. Text
  typed with \`android_act\` is judged the same way. \`svc wifi disable\` over wireless debugging cuts the link you are
  using.
- **Prefer a command when there is one.** \`am start -n <package>/<activity>\` opens an app exactly, \`pm list packages\`
  lists them, \`dumpsys\` reads state, and \`android_logcat\` shows why an app crashed. Use the screen for what has no
  command.

## A Wear OS watch on this machine

A Wear OS watch is driven by the same \`android_*\` tools, and \`android_devices\` says \`"form": "watch"\` for it. A
watch has no USB debugging to speak of, so it is reached over wireless debugging:

- **Connecting it.** On the watch, Settings > System > About > Versions: tap Build number seven times. Then Settings >
  Developer options: ADB debugging on, Wireless debugging on, Pair new device. \`adb pair <ip>:<pairing port> <code>\` and
  \`adb connect <ip>:<port>\` follow as for a phone, with the code the watch shows; the watch and this machine have to be on
  the same Wi-Fi network.
- **It drops off.** A watch turns its Wi-Fi off while its phone is near over Bluetooth, and adb then reads it as
  offline. Ask the person to leave it on its charger, or to set its Wi-Fi to stay on, and connect again.
- **Its controls, as \`android_act\` drives them.** \`scroll\` up or down turns the crown (a scroll at an element or a
  coordinate swipes there instead). \`home\` always ends on the watch face, though Home itself goes back and forth
  between the face and the app list. \`recents\` presses the side button. A screen that has dimmed is woken before any
  input, and the answer says so.
- **Its gestures**, for \`swipe\`: from the left edge to the right goes back; on the watch face, left opens the tiles,
  up the notifications, down quick settings. Tiles are read like any screen, with \`android_ui_elements\`.
- **Links open on the phone.** An https link opened on the watch hands off to the paired phone; open an app on the
  watch itself with \`am start\` or from its app list.
- **A phone and a watch attached together** are two devices: pass \`serial\` to every call.`;

// (2026-10-13) The section a device on Intentic OS adds (_hosts/README.md): the box boots straight into Intentic, and the
// sandbox reading this may be the one that looks after it. Only for a machine whose facts say so (DeviceFacts.intenticOs),
// since the os_* tools exist nowhere else.
const INTENTIC_OS_NOTE = `## This device is an Intentic OS box, and you may be its steward

"\${id}" runs Intentic OS: an immutable Linux that boots straight into Intentic, with Docker, \`ic\` and this device's
agent built in and nothing else to keep up to date by hand. Its sandboxes run here, very likely yours among them, and
the first sandbox paired with a box is the one meant to look after it. Its OS has tools of its own:

| Tool | What it does |
| --- | --- |
| \`mcp__devices__os_status\` | The OS as JSON: edition, version, channel, the system that runs, the one staged and the one to go back to, whether the next boot changes anything, and this boot's health verdict. |
| \`mcp__devices__os_update\` | \`check\` asks whether a newer image is out; \`stage\` downloads it for the next boot and restarts nothing; \`apply\` stages it and reboots the machine into it. |
| \`mcp__devices__os_rollback\` | Queue the previous system for the next boot, or \`apply: true\` to reboot into it now. |
| \`mcp__devices__os_reboot\` | Reboot the orderly way: every sandbox is left a note to pick up again, then the machine restarts. |
| \`mcp__devices__os_channel\` | Follow \`stable\` or \`beta\`: stages that channel's image for the next boot, restarts nothing. |
| \`mcp__devices__os_usage\` | What used it over a time, last night as well and with it off: CPU, memory, disk, network, energy and battery, by part, by program and by version. Which part used the battery is an estimate. |

1. **Manage the sandboxes and the OS only through the device tools**: these and the sandbox tools above. Never ask for
   the Docker socket, and do not manage either with \`os\` or \`docker\` through \`run_command\`: \`ic\` keeps the
   records every sandbox's resume and the next boot's health check read, and the same switch governs both spellings.
2. **\`os_status\` first**, before any other OS call, and whenever the owner asks how the box is.
3. **Stage updates freely** when "Manage sandboxes on this device" is on: \`os_update\` with \`stage\`, and
   \`os_channel\`, download for the next boot and restart nothing.
4. **Apply, reboot and roll back only after the owner says yes in chat.** \`os_update\` \`apply\`, \`os_rollback\` with
   \`apply\` and \`os_reboot\` restart the whole machine, and every sandbox on it with it, this one included: your turn
   ends with the call. Say what will happen and what is staged, ask, and wait for their answer.
5. **After a reboot**, in the next turn: \`os_status\` (\`health\`: its verdict, and which checks \`failed\`) and
   \`list_sandboxes\` (everything that ran before is running again). A new system whose first start does not come
   up healthy goes back to the previous one by itself: if \`booted\` is not the version you staged, that is what
   happened, and the owner should hear it from you. \`os_status\` then names that image under \`failedUpdate\`. It is
   never staged again (\`os_update\` \`check\` names it under \`failed\`, and \`stage\` downloads nothing): do not try
   to install it some other way, and wait for the channel's next image.

Its settings have tools of their own too, the same things a person changes in System settings on its own screen:

| Tool | What it does |
| --- | --- |
| \`mcp__devices__os_network_status\` | How it is online now: Wi-Fi, a wire or not at all, with the network's name and signal. |
| \`mcp__devices__os_wifi_list\` | The Wi-Fi networks in reach, after a fresh scan: signal, whether each needs a password, is known, is in use. |
| \`mcp__devices__os_wifi_connect\` | Join a network by its name. One it has joined before, or an open one, needs no \`password\`. |
| \`mcp__devices__os_wifi_forget\` | Forget a network it knows, so it stops rejoining it. |
| \`mcp__devices__os_wifi_radio\` | Turn Wi-Fi on or off. |
| \`mcp__devices__os_sound_status\` | The volume, whether it is muted, and what it plays on. |
| \`mcp__devices__os_sound_set\` | Set the volume, mute or unmute; answers with the sound after. |
| \`mcp__devices__os_sound_outputs\` | Every speaker, headphone and screen that can play sound, each by an \`id\`. |
| \`mcp__devices__os_sound_output\` | Play the sound on another of those. |
| \`mcp__devices__os_sound_inputs\` | Its microphones, each by an \`id\`, how loud the one in use hears and whether it is muted. |
| \`mcp__devices__os_sound_input_set\` | Hear through another of those, set how loud it hears, mute or unmute it. |
| \`mcp__devices__os_display_list\` | Its screens, each with the modes it offers and its scale. The server edition has none and says so. |
| \`mcp__devices__os_display_set\` | Change a screen's mode or scale. |
| \`mcp__devices__os_keyboard_status\` | The keyboard layout in use. |
| \`mcp__devices__os_keyboard_layouts\` | The layouts it knows, about a hundred: give \`search\` ("German", "ch"). |
| \`mcp__devices__os_keyboard_set\` | Set the layout, and its variant. |
| \`mcp__devices__os_pointer_status\` | How its touchpad and mouse are set: speed, scroll direction, tap to click. |
| \`mcp__devices__os_pointer_set\` | Change one of the two. |
| \`mcp__devices__os_brightness_status\` | How bright a laptop's own screen is, 1 to 100. |
| \`mcp__devices__os_brightness_set\` | Set it. |
| \`mcp__devices__os_games_status\` | What a game in front gets: whether its sandbox comes first, full power, and each screen's variable refresh and tearing. |
| \`mcp__devices__os_games_set\` | Change it. |
| \`mcp__devices__os_bluetooth_status\` | Bluetooth: whether it is on, and what is paired, connected and how full each battery is. |
| \`mcp__devices__os_bluetooth_scan\` | What is near and waits to be paired. |
| \`mcp__devices__os_bluetooth_pair\` | Pair with one of those, by its \`address\`. A keyboard answers with a code the person types on it. |
| \`mcp__devices__os_bluetooth_connect\` | Connect a paired one; \`os_bluetooth_disconnect\` lets it go, \`os_bluetooth_forget\` undoes the pairing. |
| \`mcp__devices__os_bluetooth_switch\` | Turn Bluetooth on or off. |
| \`mcp__devices__os_power_state\` | Its screen (on, dark, locked), its lid, whether it runs on battery, whether it was told to sleep, when it wakes itself. |
| \`mcp__devices__os_screen_rest\` | Turn its screen dark (it locks where the owner has a PIN) or back on. Nothing else stops. |
| \`mcp__devices__os_sleep\` | Put the whole machine to sleep once its agents are done. Every sandbox on it stops until it wakes. |
| \`mcp__devices__os_power_set\` | When its screen goes dark by itself, and what closing its lid does. |
| \`mcp__devices__os_clock_status\` | Its time zone, and whether the network sets its clock. |
| \`mcp__devices__os_time_zone_set\` | Set the time zone. |
| \`mcp__devices__os_drives_list\` | The USB sticks, disks and memory cards plugged into it. |
| \`mcp__devices__os_drive_files\` | What is in one folder of one of them, opened read-only. |
| \`mcp__devices__os_drive_import\` | Copy everything on one of them, or one folder or file, into a sandbox here; minutes for a big drive. |
| \`mcp__devices__os_drive_eject\` | Eject one so it can be pulled out safely. |

1. **Read before you change**: \`os_network_status\` or \`os_wifi_list\` before a Wi-Fi change, \`os_sound_outputs\`
   or \`os_sound_inputs\` before switching to another (an id can change when a device is plugged in again),
   \`os_display_list\` before a mode, \`os_keyboard_layouts\` before a layout, \`os_drives_list\` before an import or an
   eject. Use these rather than \`wpctl\`, \`swaymsg\` or \`os\` through \`run_command\`.
2. **Reading takes "Run commands" or "Manage sandboxes on this device"; every change takes "Manage sandboxes on this
   device"**: Wi-Fi, sound, screens, the keyboard, the pointer, Bluetooth, the screen's rest, sleep, the time zone, and importing or ejecting a drive.
3. **Never ask for a Wi-Fi password in chat**: it would stay in the transcript. When a network needs one, ask the owner
   to join it in System settings on the machine's own screen, or to give it to you some way that does not leave it in
   the transcript.
4. **Get the owner's yes before turning Wi-Fi off or forgetting the network in use.** When Wi-Fi is how the box is
   online, either cuts every sandbox here off, your own model included, and nothing on this side could turn it back on.
   The same for \`os_sleep\`: it stops every sandbox here too, though not before their agents are done.
5. **Confirm before ejecting a drive, or importing into a sandbox other than the one asking.** An import lands in
   \`${WORKSPACE_ROOT}/Imports/<label>-<date>\` of the sandbox it names (or in \`path\` inside its \`${WORKSPACE_ROOT}\`), and leaves the drive
   as it was.

`;

export const HOST_TOOLS_NOTE = HOST_TOOLS_CORE + HOST_TOOLS_SCREEN;

/** The note a device's skill renders with: the Intentic OS section when its facts say it boots Intentic OS. */
export const hostToolsNote = (facts: Pick<DeviceFacts, "intenticOs"> | undefined): string =>
    isIntenticOs(facts) ? HOST_TOOLS_CORE + INTENTIC_OS_NOTE + HOST_TOOLS_SCREEN : HOST_TOOLS_NOTE;
