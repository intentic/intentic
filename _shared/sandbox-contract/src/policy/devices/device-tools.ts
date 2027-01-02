import { isRecord } from "@intentic/base/escape";
import { z } from "zod";
import type { ToolEffect } from "../../protocol/peer-mcp-server.js";
import type { PeerKind } from "../capabilities/capability-kinds.js";
import {
    openedTarget,
    phoneShellCommand,
    type ProgramArguments,
    type ProgramReader,
    type ProgramReading,
    shellCommand,
    startedProgram,
    typedInSteps,
    typedText,
} from "../device-programs.js";
import type { ServerProvenance } from "../reserved-servers.js";

/* ONE ROW PER DEVICE TOOL (2026-12-21): everything the daemon and a device must agree on about a tool of the owner's
   computer, phone or browser. Until then the program a tool runs, whose words it answers, how long it is waited on and
   what the audit may show of it sat in five tables and two sets, each keyed by its name, and a tool could be in some and
   not in others: a missing redaction logged a secret, and nothing failed.

   The machine builds its tools from these rows (_devices/machine/src/device/device-tool.ts takes only a name in
   DEVICE_TOOLS), and mcp.integration.test.ts there, mcp.test.ts in _devices/webext and the daemon's phone-peer.test.ts
   hold each table equal to what is served. DAEMON_DEVICE_TOOLS are the few the daemon answers itself. The daemon judges from its own copy: a tool only a newer device has is in no
   row here, so its answer is outside content, it is waited on to the ceiling, and nothing of its arguments is shown. */

/** The daemon server every connected computer's tools are mounted behind: `mcp__devices__run_command` (hosts/devices/devices-server.ts). */
export const DEVICES_SERVER = "devices";

/* WHOSE WORDS A TOOL ANSWERS WITH (2026-12-08). A turn that took in outside content has its next delete on a device wait
   for the owner's card in Comfort. The mark is there for prompt injection, which needs text someone other than the
   owner, Intentic, the OS or the hardware could have written; reading what a computer is (`describe`) marked turns too.
   `control` is a tool whose answer holds none: the machine agent's, `ic`'s and the OS's own state, and the agent's own
   arguments said back. Everything else is `outside`, a tool with no row included, so a mistake can only ask more.
   Decided from what each tool answers today, in _devices/machine/src/device/mcp.ts and the modules it builds tools from. */

/** The arguments a tool's provenance can depend on, as the call names them; the rest are ignored. */
export const ProvenanceArgumentsSchema = z.object({ action: z.string().optional(), id: z.string().optional() });
export type ProvenanceArguments = z.infer<typeof ProvenanceArgumentsSchema>;

// `controlWhen`: control only for arguments it could read, so a call it could not is outside.
type ToolProvenance = ServerProvenance | { readonly controlWhen: (args: ProvenanceArguments) => boolean };

/* HOW LONG A CALL IS WAITED ON (2026-10-27). A post-mortem of 739k agent tool calls found 48 device calls cut at exactly
   60.0 s with "The operation timed out.": the agent's MCP client gave up at its own default minute while `run_command`'s
   schema promised 120 s by default and 600 s at most, and the command ran on with nobody waiting. The machine (which
   enforces these) and the daemon (which sizes the bridge's wait on each call from them) read the same row, so a call's
   transport deadline follows the deadline the call itself asked for. */

// The arguments a deadline is read from. One of the wrong type reads as absent rather than failing the parse: such a
// call never runs, since the device checks its input against its own schema before anything else.
export const DeadlineArgumentsSchema = z.looseObject({
    timeoutMs: z.number().positive().optional().catch(undefined),
    timeout: z.number().positive().optional().catch(undefined),
    waitFor: z.string().optional().catch(undefined),
    untilExit: z.boolean().optional().catch(undefined),
});
export type DeadlineArguments = z.infer<typeof DeadlineArgumentsSchema>;

/** A tool whose own `timeoutMs` argument bounds it. */
export interface OwnDeadline {
    readonly defaultMs: number;
    readonly maxMs: number;
    /**
     * What passing it ends on the device: the command, together with everything it started, or only the wait, the program
     * being watched running on.
     */
    readonly ends: "command" | "wait";
    /** The device reads `timeout` as `timeoutMs` too, `timeoutMs` winning when both are given. */
    readonly alsoTimeout?: true;
    /** Whether a call with these arguments waits at all; absent means it always does. */
    readonly applies?: (args: DeadlineArguments) => boolean;
}

/** An argument the audit shows as it was sent; with an action, only in a call of that action; `steps` holds more calls of the
    same tool, each shown as one. */
type ShownArgument = string | { readonly argument: string; readonly inAction: string } | { readonly steps: string };

interface PeerToolRow {
    readonly provenance: ToolProvenance;
    /** Where a call's arguments carry a program: a command, a target that may be one, or text typed where one could run. */
    readonly program?: ProgramReader | NoProgram;
    /** Called by the daemon alone: never listed to an agent, and answered as a tool the peer does not have. */
    readonly daemonOnly?: true;
}

// Why a destructive tool carries no program for the gate to judge.
interface NoProgram {
    readonly none: string;
}

/** A tool of the owner's computer. A destructive one says where its program is, or why it carries none. */
type DeviceToolRow = PeerToolRow & {
    /**
     * Its own deadline; or `quick`, answering in seconds on a device that is well (the screen, input, windows, the
     * clipboard), so one that has not is wedged there; absent, the bridge's ceiling.
     */
    readonly deadline?: "quick" | OwnDeadline;
    /**
     * What the audit shows of its arguments. Typed text, passwords, tokens, environments and anything else not named here
     * is logged as how much of it there was, so an argument nobody decided on is never the one that leaks.
     */
    readonly shows: readonly ShownArgument[];
} & ({ readonly effect: Exclude<ToolEffect, "destructive"> } | { readonly effect: "destructive"; readonly program: ProgramReader | NoProgram });

const IN_A_PAGE: NoProgram = { none: "acts inside a web page" };

// A wait is asked for, never assumed: app_status and app_logs without one answer at once.
const APP_WAIT = {
    defaultMs: 60_000,
    maxMs: 10 * 60_000,
    ends: "wait",
    applies: (args: DeadlineArguments) => args.waitFor !== undefined || args.untilExit === true,
} as const satisfies OwnDeadline;

/** Every tool the machine agent serves on a connected computer. */
export const DEVICE_TOOLS = {
    // The machine's facts: OS, shell, roots, permissions, the agent's and ic's versions, its upkeep and last exit.
    describe: { effect: "read", provenance: "control", deadline: "quick", shows: [] },

    // Outside, as every tool that answers with whatever a program printed, a fetched page included. Its deadline is long
    // enough for an install or a test run, short of the hub's 15-minute ceiling. `grant`, the sandbox's signed yes to an
    // administrator run, is not shown.
    run_command: {
        effect: "destructive",
        provenance: "outside",
        program: shellCommand,
        deadline: { defaultMs: 120_000, maxMs: 10 * 60_000, ends: "command", alsoTimeout: true },
        shows: ["command", "cwd", "in", "timeoutMs", "timeout", "admin", "why"],
    },

    // A file's text and name are whoever made the file's, and a write answers with the path resolved through links, whose
    // targets are whoever made the link's.
    read_file: { effect: "read", provenance: "outside", shows: ["path", "offset", "limit"] },
    // Replaces a whole file on a revision a partial read also gives, so what it replaced may be nowhere else.
    write_file: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "its content is written to a file, not run" },
        shows: ["path", "content", "revision"],
    },
    // What it replaces is in the call itself, so the reverse edit undoes it.
    edit_file: { effect: "write", provenance: "outside", shows: ["path", "old_string", "new_string", "revision"] },
    list_dir: { effect: "read", provenance: "outside", deadline: "quick", shows: ["path"] },
    // Nothing but the owner empties the trash folder, so the move is always undone by moving it back.
    trash_file: { effect: "write", provenance: "outside", shows: ["path"] },

    // Outside: window titles are page titles and mail subjects.
    list_windows: { effect: "read", provenance: "outside", deadline: "quick", shows: [] },
    focus_window: { effect: "write", provenance: "outside", deadline: "quick", shows: ["id"] },
    // Opening a script or an installer runs it. It says back the target the agent passed; what the opened thing shows is a
    // screenshot's business.
    open: { effect: "destructive", provenance: "control", program: openedTarget, shows: ["target"] },
    // A write replaces what the owner had copied, which nothing else keeps, and says how many characters went on it. A read
    // answers a count today, but an agent before 2026-11-24 answered the clipboard's whole text, so a read stays outside.
    clipboard: {
        effect: "destructive",
        provenance: { controlWhen: (args) => args.action === "write" },
        program: typedText("text", "write"),
        deadline: "quick",
        shows: ["action"],
    },

    // The agent's own browser on the computer; every answer is the page's.
    browser_open: { effect: "write", provenance: "outside", shows: ["url"] },
    browser_navigate: { effect: "write", provenance: "outside", shows: ["url"] },
    browser_navigate_back: { effect: "write", provenance: "outside", shows: [] },
    browser_snapshot: { effect: "read", provenance: "outside", shows: [] },
    browser_read: { effect: "read", provenance: "outside", shows: [] },
    browser_wait_for: { effect: "read", provenance: "outside", shows: ["text", "textGone", "time"] },
    // Listing reads, but `select` switches the tab every other browser tool acts on.
    browser_tabs: { effect: "write", provenance: "outside", shows: ["select"] },
    // A click can buy, send or delete on any site the owner signed into in that browser.
    browser_click: { effect: "destructive", provenance: "outside", program: IN_A_PAGE, shows: ["target", "element"] },
    // Replaces what the field held, and `submit` sends the form. Its text is as likely a password as any typed text.
    browser_type: { effect: "destructive", provenance: "outside", program: IN_A_PAGE, shows: ["target", "element", "submit"] },
    // Enter submits and Delete deletes, whatever has focus.
    browser_press_key: { effect: "destructive", provenance: "outside", program: IN_A_PAGE, shows: ["key"] },
    // The pointer over the page changes what it shows, nothing it keeps.
    browser_hover: { effect: "write", provenance: "outside", shows: ["target", "element"] },
    // Picking an option can submit or navigate, as a page's change handler decides.
    browser_select_option: { effect: "destructive", provenance: "outside", program: IN_A_PAGE, shows: ["target", "element", "values"] },
    // The file's bytes go to whatever site the page belongs to.
    browser_file_upload: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "hands a file the roots allow to a web page, nothing run" },
        shows: ["paths", "target", "element"],
    },
    // OK on "Delete 3 files?" deletes them. A page's prompt may ask for a password, so what it is answered is not shown.
    browser_handle_dialog: { effect: "destructive", provenance: "outside", program: { none: "answers a web page's own dialog" }, shows: ["accept"] },
    browser_screenshot: { effect: "read", provenance: "outside", shows: ["selector"] },
    browser_console: { effect: "read", provenance: "outside", shows: ["limit", "errorsOnly"] },
    // Any script in a page the owner may be signed into: it can click, submit and send as they would.
    browser_evaluate: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "runs JavaScript inside a web page, in the browser's own sandbox" },
        shows: ["expression", "timeoutMs"],
    },
    // Brings the tab to the front, and `until` is the agent's own script in the page.
    browser_frames: { effect: "write", provenance: "outside", shows: ["count", "until", "waitMs"] },

    // The owner's own mouse and keyboard: anything they could do at the desk, a terminal included. Its `text` is shown only
    // where it names a key combination, which holds nothing to leak.
    device: {
        effect: "destructive",
        provenance: "outside",
        program: typedInSteps,
        deadline: "quick",
        shows: ["action", "coordinate", "element", "frame", "to", "via", "holding", { argument: "text", inAction: "key" }, "direction", "amount", "scale", "ms", { steps: "next" }],
    },
    screenshot: { effect: "read", provenance: "outside", deadline: "quick", shows: ["display", "window", "region", "marks"] },
    ui_elements: { effect: "read", provenance: "outside", deadline: "quick", shows: ["window", "query"] },
    // A press can send, buy or delete as surely as a click.
    ui_act: {
        effect: "destructive",
        provenance: "outside",
        program: typedText("value", "set_value"),
        deadline: "quick",
        shows: ["element", "action"],
    },

    // adb's listing: serial, state, model, Android version, screen size.
    android_devices: { effect: "read", provenance: "control", deadline: "quick", shows: [] },
    android_screenshot: { effect: "read", provenance: "outside", deadline: "quick", shows: ["serial"] },
    android_ui_elements: { effect: "read", provenance: "outside", deadline: "quick", shows: ["serial", "query"] },
    // Whatever the owner could do with the phone in their hand: send, buy, delete.
    android_act: {
        effect: "destructive",
        provenance: "outside",
        program: typedText("text", "type"),
        deadline: "quick",
        shows: [
            "serial",
            "action",
            "element",
            "coordinate",
            "frame",
            "to",
            { argument: "text", inAction: "key" },
            "direction",
            "amount",
            "ms",
            "app",
        ],
    },
    android_shell: {
        effect: "destructive",
        provenance: "outside",
        program: phoneShellCommand,
        deadline: { defaultMs: 60_000, maxMs: 10 * 60_000, ends: "command" },
        shows: ["serial", "command", "timeoutMs", "app"],
    },
    // Replaces the installed version, which nothing here can put back. A failure ends with adb's own tail.
    android_install: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "installs an APK the owner's phone asks to confirm" },
        shows: ["serial", "path"],
    },
    android_logcat: { effect: "read", provenance: "outside", shows: ["serial", "lines", "package", "tag", "priority"] },

    // `env` is where a program is handed its keys, so it is not shown.
    app_start: {
        effect: "destructive",
        provenance: "outside",
        program: startedProgram,
        shows: ["program", "args", "cwd", "name", "isolated", "network", "stopGraceSeconds"],
    },
    // Without an id: this sandbox's runs (id, name, pid, how each ended) and the builds it pushed. With one it adds the
    // program's last output and its windows' titles, so it is outside.
    app_status: {
        effect: "read",
        provenance: { controlWhen: (args) => args.id === undefined },
        deadline: APP_WAIT,
        shows: ["id", "waitFor", "untilExit", "timeoutMs"],
    },
    app_logs: { effect: "read", provenance: "outside", deadline: APP_WAIT, shows: ["id", "lines", "grep", "waitFor", "untilExit", "timeoutMs"] },
    // A sentence and pids.
    app_stop: { effect: "write", provenance: "control", shows: ["id", "force", "by"] },

    // ic's own JSON and words about Intentic's own containers. manage_, swap_ and reshape_sandbox are outside: a failure
    // answers with ic's whole run, which can hold an environment build's output.
    list_sandboxes: { effect: "read", provenance: "control", shows: ["movedAway"] },
    manage_sandbox: { effect: "write", provenance: "outside", shows: ["op", "slug"] },
    // Files and history are kept, and 'rollback' returns the image an update replaced.
    swap_sandbox: { effect: "write", provenance: "outside", shows: ["op", "slug", "hash", "to"] },
    reshape_sandbox: {
        effect: "write",
        provenance: "outside",
        shows: ["memoryGib", "cpus", "privileged", "gpu", "swapGib", "slug", "when", "forget"],
    },
    remove_sandbox: {
        effect: "destructive",
        provenance: "control",
        program: { none: "names a sandbox slug and goes to ic; its own switch and the daemon's restart gate decide" },
        shows: ["slug"],
    },
    sandbox_logs: { effect: "read", provenance: "outside", shows: ["slug", "lines"] },
    // Another sandbox's transcripts.
    inspect_sandbox: { effect: "read", provenance: "outside", shows: ["slug", "command", "args"] },
    // audit.jsonl records every caller's arguments (commands, URLs), and machine.log programs' failures.
    device_logs: { effect: "read", provenance: "outside", shows: ["name", "lines", "grep", "tool", "failedOnly"] },
    diagnose_sandbox: { effect: "read", provenance: "control", shows: ["slug"] },

    // Outside: compose and container files, image pulls and builds, deploy hooks. deploy_stack's rendered `env` and its
    // `registries` logins (2026-11-25) are not shown.
    list_stacks: { effect: "read", provenance: "outside", shows: [] },
    stack_action: { effect: "write", provenance: "outside", shows: ["name", "op"] },
    stack_logs: { effect: "read", provenance: "outside", shows: ["name", "tail"] },
    stack_inspect: { effect: "read", provenance: "outside", shows: ["name", "view", "service", "path"] },
    deploy_stack: {
        effect: "write",
        provenance: "outside",
        shows: ["source", "name", "composeFile", "commit", "mode", "hooks", "health", "pins", "adopt"],
    },
    // Disk, memory and load numbers.
    host_stats: { effect: "read", provenance: "control", shows: [] },

    // `job` is a workflow's job name, which a pull request's author writes. Registering and removing answer with
    // config.sh's and GitHub's words, and take a runner `token`, which is not shown.
    ci_runners: { effect: "read", provenance: "outside", shows: [] },
    // The fleet service's sentence.
    ci_runner_action: { effect: "write", provenance: "control", shows: ["name", "op"] },
    ci_runner_logs: { effect: "read", provenance: "outside", shows: ["name", "tail"] },
    ci_runner_register: { effect: "write", provenance: "outside", shows: ["url", "name", "labels", "user"] },
    ci_runner_remove: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "names a runner the fleet service found here; it runs the runner's own svc.sh and config.sh, nothing sent" },
        shows: ["name"],
    },

    // An app's name is whoever made its desktop entry, shortcut or bundle, and a job's log is what a package manager and an
    // installer printed.
    installed_apps: { effect: "read", provenance: "outside", shows: [] },
    app_job: { effect: "read", provenance: "outside", shows: ["id"] },
    launch_app: { effect: "write", provenance: "outside", shows: ["app"] },
    install_app: { effect: "write", provenance: "outside", shows: ["manager", "package", "name", "listing"] },
    install_app_file: { effect: "write", provenance: "outside", shows: ["path", "name", "listing"] },
    uninstall_app: {
        effect: "destructive",
        provenance: "outside",
        program: { none: "names an app installed here; its package manager or its own registered uninstaller removes it, nothing sent" },
        shows: ["app"],
    },
    // A sentence about a job the agent itself started.
    cancel_app_job: { effect: "write", provenance: "control", shows: ["id"] },

    // ic's words about the OS it installed, the agent's own ssid, output id, layout or device said back, and the screens'
    // connector names, modes and makers. Outside among them: a network's name is whoever runs the access point's, a
    // Bluetooth speaker or headset is named by its own device, and a drive's label and every name on it are whoever wrote them's.
    os_status: { effect: "read", provenance: "control", shows: [] },
    os_update: { effect: "write", provenance: "control", shows: ["op"] },
    os_rollback: { effect: "write", provenance: "control", shows: ["apply"] },
    os_reboot: { effect: "write", provenance: "control", shows: [] },
    os_channel: { effect: "write", provenance: "control", shows: ["channel"] },
    os_network_status: { effect: "read", provenance: "outside", shows: [] },
    os_wifi_list: { effect: "read", provenance: "outside", shows: [] },
    // The `password` is not shown.
    os_wifi_connect: { effect: "write", provenance: "control", shows: ["ssid"] },
    os_wifi_forget: { effect: "write", provenance: "control", shows: ["ssid"] },
    os_wifi_radio: { effect: "write", provenance: "control", shows: ["on"] },
    os_sound_status: { effect: "read", provenance: "outside", shows: [] },
    os_sound_set: { effect: "write", provenance: "outside", shows: ["volume", "muted"] },
    os_sound_outputs: { effect: "read", provenance: "outside", shows: [] },
    os_sound_output: { effect: "write", provenance: "control", shows: ["id"] },
    os_sound_inputs: { effect: "read", provenance: "outside", shows: [] },
    os_sound_input_set: { effect: "write", provenance: "outside", shows: ["id", "volume", "muted"] },
    os_sound_effects: { effect: "read", provenance: "control", shows: [] },
    os_sound_effects_set: { effect: "write", provenance: "control", shows: ["fuller", "even", "surround"] },
    os_display_list: { effect: "read", provenance: "control", shows: [] },
    os_display_set: { effect: "write", provenance: "control", shows: ["output", "mode", "scale"] },
    os_display_arrange: { effect: "write", provenance: "control", shows: ["screens"] },
    os_keyboard_status: { effect: "read", provenance: "control", shows: [] },
    os_keyboard_layouts: { effect: "read", provenance: "control", shows: ["search"] },
    os_keyboard_set: { effect: "write", provenance: "control", shows: ["layout", "variant"] },
    os_pointer_status: { effect: "read", provenance: "control", shows: [] },
    os_pointer_set: { effect: "write", provenance: "control", shows: ["device", "tap", "naturalScroll", "speed", "acceleration"] },
    os_brightness_status: { effect: "read", provenance: "control", shows: [] },
    os_brightness_set: { effect: "write", provenance: "control", shows: ["percent"] },
    os_games_status: { effect: "read", provenance: "control", shows: [] },
    os_games_set: { effect: "write", provenance: "control", shows: ["first", "fullPower", "nvidiaBoost", "relaxSplitLocks", "stopHung", "hdmiAwake", "fastBluetooth", "disableErtm", "screen", "adaptiveSync", "tearing"] },
    os_bluetooth_status: { effect: "read", provenance: "outside", shows: [] },
    os_bluetooth_scan: { effect: "read", provenance: "outside", shows: ["seconds"] },
    // ic's sentences name the device as it names itself.
    os_bluetooth_pair: { effect: "write", provenance: "outside", shows: ["address"] },
    os_bluetooth_connect: { effect: "write", provenance: "outside", shows: ["address"] },
    os_bluetooth_disconnect: { effect: "write", provenance: "outside", shows: ["address"] },
    os_bluetooth_forget: { effect: "write", provenance: "outside", shows: ["address"] },
    os_bluetooth_switch: { effect: "write", provenance: "control", shows: ["on"] },
    // A printer names itself too, and its jobs are named by whoever printed them.
    os_printers_status: { effect: "read", provenance: "outside", shows: [] },
    os_printers_look: { effect: "read", provenance: "outside", shows: ["seconds"] },
    // The `password` of these is not shown.
    os_printers_add: { effect: "write", provenance: "outside", shows: ["address", "user"] },
    os_printers_sign_in: { effect: "write", provenance: "outside", shows: ["id", "user"] },
    os_printers_remove: { effect: "write", provenance: "outside", shows: ["id"] },
    os_printers_prefer: { effect: "write", provenance: "outside", shows: ["id"] },
    os_printers_cancel: { effect: "write", provenance: "outside", shows: ["job"] },
    os_printers_print: { effect: "write", provenance: "outside", shows: ["file", "printer", "copies", "pages", "color", "sides", "paper", "title"] },
    os_scanners_look: { effect: "read", provenance: "outside", shows: ["seconds"] },
    os_scanners_show: { effect: "read", provenance: "outside", shows: ["address", "user"] },
    os_scanners_scan: { effect: "write", provenance: "outside", shows: ["address", "to", "source", "color", "dpi", "paper", "user"] },
    os_power_state: { effect: "read", provenance: "control", shows: [] },
    // Pictures of what was on the screen, and the titles of its windows.
    os_screen_history: { effect: "read", provenance: "outside", shows: ["moment", "from", "to"] },
    os_screen_rest: { effect: "write", provenance: "control", shows: ["screen"] },
    os_sleep: { effect: "write", provenance: "control", shows: [] },
    os_power_set: { effect: "write", provenance: "control", shows: ["darkAfterMinutes", "whenLidClosed"] },
    os_clock_status: { effect: "read", provenance: "control", shows: [] },
    os_time_zone_set: { effect: "write", provenance: "control", shows: ["zone"] },
    os_drives_list: { effect: "read", provenance: "outside", shows: [] },
    os_drive_files: { effect: "read", provenance: "outside", shows: ["device", "path"] },
    os_drive_import: { effect: "write", provenance: "outside", shows: ["device", "sandbox", "path", "from"] },
    os_drive_eject: { effect: "write", provenance: "control", shows: ["device"] },
} as const satisfies Readonly<Record<string, DeviceToolRow>>;

/** The name of a tool the machine agent serves. */
export type DeviceToolName = keyof typeof DEVICE_TOOLS;

/** The tools the devices server answers from what the sandbox itself keeps about a computer, so also while it is off. */
export const DAEMON_DEVICE_TOOLS = {
    // Counts, and the names the system's image gives its own parts and programs (hosts/os-usage/).
    os_usage: { provenance: "control" },
} as const satisfies Readonly<Record<string, PeerToolRow>>;

/** The name of a tool the daemon answers for a computer. */
export type DaemonDeviceToolName = keyof typeof DAEMON_DEVICE_TOOLS;

/* The tools of the owner's phone (the Intentic Device app, _devices/android) and of their own browser (the extension,
   _devices/webext). What each does to the world is told by its own `tools/list`, and each keeps its own record of what it
   did; here is whose words it answers with, and the text it types. Control is the app's own voice; everything else carries
   text the screen, a page, another app or a notification wrote. */

const PHONE_TOOLS = {
    describe: { provenance: "control" },
    ask_access: { provenance: "control" },
    write_file: { provenance: "control" },
    trash_file: { provenance: "control" },
    // Android lets no app read it back, so every call is a write.
    clipboard: { provenance: "control", program: typedText("text") },
    screenshot: { provenance: "outside" },
    open: { provenance: "outside" },
    apps: { provenance: "outside" },
    list_dir: { provenance: "outside" },
    read_file: { provenance: "outside" },
    notifications: { provenance: "outside" },
    ui_elements: { provenance: "outside" },
    ui_act: { provenance: "outside", program: typedInSteps },
    device: { provenance: "outside" },
    // The app's own name and package, a crash and a log are words of whatever was installed.
    install_app: { provenance: "outside" },
    run_app: { provenance: "outside" },
    app_logs: { provenance: "outside" },
} as const satisfies Readonly<Record<string, PeerToolRow>>;

const BROWSER_TOOLS = {
    describe: { provenance: "control" },
    ask_access: { provenance: "control" },
    connect_site: { provenance: "control" },
    lend_site: { provenance: "control" },
    // The script tools that change a script answer with the extension's words and the agent's own script names.
    script_install: { provenance: "control" },
    script_update: { provenance: "control" },
    script_toggle: { provenance: "control" },
    script_remove: { provenance: "control" },
    // A tab's title, and whatever a script read off a page.
    script_try: { provenance: "outside" },
    script_logs: { provenance: "outside" },
    // Names other sandboxes' scripts too.
    scripts: { provenance: "outside" },
    // A tab's title and URL are page-controlled strings, however much the listing looks like the extension talking.
    tabs: { provenance: "outside" },
    open: { provenance: "outside" },
    snapshot: { provenance: "outside" },
    read: { provenance: "outside" },
    click: { provenance: "outside" },
    fill: { provenance: "outside" },
    select_option: { provenance: "outside" },
    key: { provenance: "outside" },
    scroll: { provenance: "outside" },
    wait_for: { provenance: "outside" },
    screenshot: { provenance: "outside" },
    save_media: { provenance: "outside" },
    upload_file: { provenance: "outside" },
    chatgpt_send: { provenance: "outside" },
    chatgpt_read: { provenance: "outside" },
    // Takes a ticket only the daemon mints, for a secret the agent must not hold (webext/secret-tickets.ts). A guessed
    // ticket would type nothing, but a tool the model cannot use is one it should not be shown.
    type_ticket: { provenance: "outside", daemonOnly: true },
} as const satisfies Readonly<Record<string, PeerToolRow>>;

/** Every tool of everything of the owner's that dials in, by the capability kind of its card. */
export const PEER_TOOLS = { device: { ...DEVICE_TOOLS, ...DAEMON_DEVICE_TOOLS }, phone: PHONE_TOOLS, webext: BROWSER_TOOLS } as const satisfies Readonly<Record<PeerKind, unknown>>;

const rowOf = (peer: PeerKind, tool: string): PeerToolRow | undefined => {
    const rows: Readonly<Record<string, PeerToolRow>> = PEER_TOOLS[peer];
    return Object.hasOwn(rows, tool) ? rows[tool] : undefined;
};

const deviceRowOf = (tool: string): DeviceToolRow | undefined => {
    const rows: Readonly<Record<string, DeviceToolRow>> = DEVICE_TOOLS;
    return Object.hasOwn(rows, tool) ? rows[tool] : undefined;
};

/** Whose words one call's answer carries. `args` undefined is a call whose arguments could not be read. */
export const toolProvenance = (peer: PeerKind, tool: string, args?: ProvenanceArguments): ServerProvenance => {
    const provenance = rowOf(peer, tool)?.provenance ?? "outside";
    if (typeof provenance === "string") {
        return provenance;
    }
    return args !== undefined && provenance.controlWhen(args) ? "control" : "outside";
};

/** Whether only the daemon calls this tool of the peer's. */
export const isDaemonOnly = (peer: PeerKind, tool: string): boolean => rowOf(peer, tool)?.daemonOnly === true;

/** The program a `tools/call` of `tool` carries, or undefined for a tool that carries none or a call with nothing in the place its row looks. */
export const programInCall = (tool: string, args: ProgramArguments, peer: PeerKind = "device"): ProgramReading | undefined => {
    const program = rowOf(peer, tool)?.program;
    const read = typeof program === "function" ? program(args) : undefined;
    return read === undefined ? undefined : { tool, ...read };
};

/**
 * The deadline one call runs under on the device: its own `timeoutMs`, else the tool's default, never past the maximum;
 * `quick` for a tool that answers in seconds; undefined for one bound only by the bridge's ceiling.
 */
export const deviceDeadlineOf = (
    tool: string,
    args: DeadlineArguments,
): "quick" | (Pick<OwnDeadline, "ends"> & { readonly ms: number }) | undefined => {
    const deadline = deviceRowOf(tool)?.deadline;
    if (deadline === undefined || deadline === "quick") {
        return deadline;
    }
    if (deadline.applies?.(args) === false) {
        return undefined;
    }
    const asked = args.timeoutMs ?? (deadline.alsoTimeout === true ? args.timeout : undefined);
    return { ms: Math.min(asked ?? deadline.defaultMs, deadline.maxMs), ends: deadline.ends };
};

const sizeOf = (value: unknown): string =>
    Array.isArray(value)
        ? `<${value.length} entries>`
        : isRecord(value)
          ? `<${Object.keys(value).length} entries>`
          : `<${String(value).length} characters>`;

/** One call's arguments as the computer's audit log records them: what the tool's row shows as it was sent, the rest as how much of it there was. */
export const auditDetail = (tool: string, args: Readonly<Record<string, unknown>>): string => {
    const shows = deviceRowOf(tool)?.shows ?? [];
    const shownOf = (call: Readonly<Record<string, unknown>>): Record<string, unknown> =>
        Object.fromEntries(
            Object.entries(call).map(([name, value]) => {
                const as = shows.find((each) => (typeof each === "string" ? each === name : "steps" in each ? each.steps === name : each.argument === name && each.inAction === call["action"]));
                if (as === undefined) {
                    return [name, sizeOf(value)];
                }
                const steps = typeof as !== "string" && "steps" in as;
                return [name, steps ? (Array.isArray(value) ? value.map((step) => (isRecord(step) ? shownOf(step) : sizeOf(step))) : sizeOf(value)) : value];
            }),
        );
    return JSON.stringify(shownOf(args)).slice(0, 500);
};
