import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { isIntenticOs } from "@intentic/sandbox-contract/schemas/intentic-os";
import { BUILTIN_SKILLS_ROOT } from "../../store/loaded-skills.js";

// What holds for every computer and only some of the work, once in the image rather than in each computer's skill
// (2026-12-30): six computers had six copies, 10,000 to 12,000 tokens a load and four fifths of it the same.
export const DEVICE_REFERENCES = `${BUILTIN_SKILLS_ROOT}/intentic/references`;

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
Each tool's own description says what it takes and which switch it needs. By job, without the \`mcp__devices__\` in front:

| For | Tools |
| --- | --- |
| this machine: OS, shell, home, the folders you may touch | \`describe\` |
| a command | \`run_command\` |
| files | \`read_file\` \`edit_file\` \`write_file\` \`list_dir\` \`trash_file\` (there is no delete tool, on purpose) |
| the web | \`browser_open\` and the other \`browser_*\` |
| the screen | \`screenshot\` \`list_windows\` \`focus_window\` \`open\` \`ui_elements\` \`ui_act\` \`device\` (mouse and keyboard) \`clipboard\` |
| a program that keeps running | \`app_start\` \`app_status\` \`app_logs\` \`app_stop\` |
| installed apps | \`installed_apps\` \`launch_app\` \`install_app\` \`install_app_file\` \`uninstall_app\` \`app_job\` \`cancel_app_job\` |
| a phone or watch attached to it | \`android_devices\` and the other \`android_*\` |
| the Intentic sandboxes on it | \`list_sandboxes\` \`sandbox_logs\` \`manage_sandbox\` \`swap_sandbox\` \`reshape_sandbox\` \`remove_sandbox\`; \`inspect_sandbox\` reads another one's conversations and diagnostics, instead of \`docker exec\` |
| its Docker compose stacks | \`list_stacks\` \`stack_action\` \`stack_logs\`; a workspace repository goes there with the Deployments extension's \`deploy_to_device\`, since \`deploy_stack\` takes only a folder the sandbox staged |
| its GitHub Actions runners | \`ci_runners\` \`ci_runner_action\` \`ci_runner_logs\`; adding or removing one takes a token GitHub mints, so that is the Pipelines view's Runners section, not \`ci_runner_register\` |
| its own records | \`device_logs\`, instead of hunting paths with \`run_command\` |

Anything that should keep running starts with \`app_start\`, never \`nohup … &\` or \`Start-Process\` through \`run_command\`: a program
started that way is on no list, so nothing can show it, stop it or say whose it is.

**The rest is written once for every computer**, in \`${DEVICE_REFERENCES}/\`. Read the one your work needs before you start:

| Before | Read |
| --- | --- |
| using the mouse and keyboard, or a native app's window | \`device-screen.md\` |
| running here a program, build, test or benchmark from the sandbox, or reaching a port or private address through this machine | \`device-programs.md\` |
| looking at or timing a web game, WebGL or WebGPU on this machine's GPU, which the sandbox does not have | \`device-gpu-page.md\` |
| an Android phone or a Wear OS watch attached to it | \`device-android.md\` |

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

// The browser is one of the agent's own on every computer but an Intentic OS one, where it is the person's.
const browserSection = (whose: string): string => `## Using a website: always the browser tools, never the pointer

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
${whose}- If a site genuinely cannot be driven this way (a canvas app, a PDF viewer), fall back to \`device\`, but say
  why you are doing it. To SEE a canvas, \`browser_screenshot\` is enough.

`;

const HOST_TOOLS_SCREEN = browserSection(`- **This is a separate browser from the user's own**, with its own profile: their tabs and session are untouched.
  The first time it opens somewhere that needs a login, say so and let the user sign in; do not go hunting for
  their credentials on the machine.
`);

const INTENTIC_OS_SCREEN = browserSection(`- **This is Intentic Browser, the person's own**, signed in as they are, and it draws the whole screen. \`browser_tabs\`
  lists every tab they have open, on every monitor, and \`select\` works in one of them. \`browser_open\` opens a tab of
  yours beside theirs, and so does \`browser_navigate\` from one of theirs: a tab of theirs never leaves its page.
- **Reading leaves a tab where it is.** Acting in one, or taking its picture, brings it in front on its monitor.
- **The browser's own settings hold too**: agents paused there do nothing, a site turned off is not opened, one set to
  Read is only read, and a click or a submit that pays, deletes or takes a password waits for the person's yes in the
  browser. That is their answer, not a fault: the pointer is no way around it.
- \`browser_evaluate\` runs only in a page of this computer (\`localhost\`), since every other one is signed in as them.
- **What was on the screen in the last five minutes** is \`os_screen_history\`, where the owner turned that on.
- **The browser's own controls** (its tabs, the launcher, System settings) are \`ui_elements\` of its windows, pressed with
  \`ui_act\`. Each web page is one element there.
`);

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

Its settings have tools too, the same things a person changes in System settings on its own screen: \`os_wifi_*\`,
\`os_network_status\`, \`os_sound_*\`, \`os_display_*\`, \`os_keyboard_*\`, \`os_pointer_*\`, \`os_brightness_*\`, \`os_games_*\`,
\`os_bluetooth_*\`, \`os_printers_*\`, \`os_scanners_*\`, \`os_power_*\`, \`os_screen_rest\`, \`os_sleep\`, \`os_clock_status\`, \`os_time_zone_set\` and
\`os_drive*\`.
**Read \`${DEVICE_REFERENCES}/device-intentic-os.md\` before you change one**: turning Wi-Fi off, forgetting its network or
putting it to sleep cuts every sandbox here off, and only a person at the machine can undo that.

`;

export const HOST_TOOLS_NOTE = HOST_TOOLS_CORE + HOST_TOOLS_SCREEN;

/** The note a device's skill renders with: the Intentic OS section when its facts say it boots Intentic OS. */
export const hostToolsNote = (facts: Pick<DeviceFacts, "intenticOs"> | undefined): string =>
    isIntenticOs(facts) ? HOST_TOOLS_CORE + INTENTIC_OS_NOTE + INTENTIC_OS_SCREEN : HOST_TOOLS_NOTE;
