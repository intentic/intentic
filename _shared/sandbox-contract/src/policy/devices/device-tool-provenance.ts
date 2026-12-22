import { z } from "zod";
import type { ServerProvenance } from "../reserved-servers.js";

/* WHICH DEVICE TOOLS CARRY CONTENT FROM OUTSIDE (2026-12-08). The `devices` server (reserved-servers.ts) is outside as a
   whole, so a turn that only asked a computer what it is (`describe`, `list_sandboxes`) was marked as having taken in
   outside content, and its next delete on a device waited for the owner's card in Comfort: 3 calls in 2 conversations
   in two weeks. The mark is there for prompt injection, which needs text someone other than the owner, Intentic, the
   OS or the hardware could have written. This table names the tools whose answer holds none: the machine agent's,
   `ic`'s and the OS's own state, and the agent's own arguments said back. Every other tool, one missing from this table
   included (a tool added tomorrow, a renamed one), stays outside, so a mistake here can only ask more. Decided from what
   each tool answers today, in _devices/machine/src/device/mcp.ts and the modules it builds tools from; the machine's
   mcp.integration.test.ts holds this table equal to the tools the machine serves, so a new tool is decided on purpose.

   Control:
   - describe: the machine's facts (OS, shell, roots, permissions, the agent's and ic's versions, its upkeep and last exit).
   - open: says back the target the agent passed; what the opened thing shows is a screenshot's business.
   - clipboard, a write only: says how many characters went on it. A read answers a count today, but an agent before
     2026-11-24 answered the clipboard's whole text, so a read stays outside.
   - android_devices: adb's listing (serial, state, model, Android version, screen size).
   - app_status without an id: this sandbox's runs (id, name, pid, how each ended) and the builds it pushed. With an id
     it adds the program's last output and its windows' titles, so it is outside.
   - app_stop: a sentence and pids.
   - list_sandboxes, diagnose_sandbox, remove_sandbox: ic's own JSON and words about Intentic's own containers.
   - host_stats: disk, memory and load numbers.
   - ci_runner_action: the fleet service's sentence.
   - cancel_app_job: a sentence about a job the agent itself started.
   - os_status, os_update, os_rollback, os_reboot, os_channel: ic's words about the OS it installed.
   - os_wifi_connect, os_wifi_forget, os_wifi_radio, os_sound_output, os_display_list, os_display_set,
     os_keyboard_status, os_keyboard_layouts, os_keyboard_set, os_drive_eject: ic's words, the agent's own ssid, output
     id, layout or device said back, and the screens' connector names, modes and makers.

   Outside, and why, where it is not plain:
   - run_command, android_shell, app_start, app_logs, android_logcat, stack_logs, ci_runner_logs, sandbox_logs: whatever
     a program printed, a fetched page included.
   - read_file; list_dir (a file's name is whoever made the file's); write_file, edit_file and trash_file, which answer
     with the path resolved through links, and a link's target is whoever made the link's.
   - screenshot, device, ui_act, ui_elements, android_screenshot, android_ui_elements, android_act, every browser_*: the
     screen or the page.
   - list_windows, focus_window: window titles are page titles and mail subjects.
   - device_logs: audit.jsonl records every caller's arguments (commands, URLs), and machine.log programs' failures.
   - inspect_sandbox: another sandbox's transcripts.
   - manage_sandbox, swap_sandbox, reshape_sandbox: a failure answers with ic's whole run, which can hold an
     environment build's output.
   - list_stacks, stack_inspect, stack_action, deploy_stack: compose and container files, image pulls and builds, deploy hooks.
   - ci_runners: `job` is a workflow's job name, which a pull request's author writes. ci_runner_register and
     ci_runner_remove: config.sh's and GitHub's words.
   - android_install: a failure ends with adb's own tail.
   - installed_apps, app_job, launch_app, install_app, uninstall_app: an app's name is whoever made its desktop entry,
     shortcut or bundle, and a job's log is what a package manager and an installer printed.
   - os_network_status, os_wifi_list: a network's name is whoever runs the access point's. os_sound_status,
     os_sound_set, os_sound_outputs, os_sound_inputs, os_sound_input_set: a Bluetooth speaker or headset is named by
     its own device. os_drives_list, os_drive_import: a drive's label is whoever formatted it's. os_drive_files: every
     name on a drive is whoever wrote it's. */

/** The daemon server every connected computer's tools are mounted behind (hosts/devices/devices-server.ts). */
export const DEVICES_SERVER = "devices";

/** The arguments a tool's provenance can depend on, as the call names them; the rest are ignored. */
export const DeviceToolArgumentsSchema = z.object({ action: z.string().optional(), id: z.string().optional() });
export type DeviceToolArguments = z.infer<typeof DeviceToolArgumentsSchema>;

// A tool whose provenance depends on its call: control only for arguments it could read, so a call it could not is outside.
interface ReadOffTheCall {
    readonly control: (args: DeviceToolArguments) => boolean;
}
type ToolProvenance = ServerProvenance | ReadOffTheCall;

const WHEN_WRITING: ReadOffTheCall = { control: (args) => args.action === "write" };
const WITHOUT_AN_ID: ReadOffTheCall = { control: (args) => args.id === undefined };

/**
 * Every tool the machine serves, decided. The "outside" rows are listed so the conformance test can tell a decided tool
 * from a forgotten one; they answer as a missing row does.
 */
export const DEVICE_TOOL_PROVENANCE: ReadonlyMap<string, ToolProvenance> = new Map<string, ToolProvenance>([
    ["describe", "control"],
    ["run_command", "outside"],
    ["read_file", "outside"],
    ["write_file", "outside"],
    ["edit_file", "outside"],
    ["list_dir", "outside"],
    ["trash_file", "outside"],
    ["list_windows", "outside"],
    ["focus_window", "outside"],
    ["open", "control"],
    ["clipboard", WHEN_WRITING],
    ["browser_open", "outside"],
    ["browser_navigate", "outside"],
    ["browser_navigate_back", "outside"],
    ["browser_snapshot", "outside"],
    ["browser_read", "outside"],
    ["browser_wait_for", "outside"],
    ["browser_tabs", "outside"],
    ["browser_click", "outside"],
    ["browser_type", "outside"],
    ["browser_press_key", "outside"],
    ["browser_hover", "outside"],
    ["browser_select_option", "outside"],
    ["browser_file_upload", "outside"],
    ["browser_handle_dialog", "outside"],
    ["browser_screenshot", "outside"],
    ["browser_console", "outside"],
    ["browser_evaluate", "outside"],
    ["browser_frames", "outside"],
    ["device", "outside"],
    ["screenshot", "outside"],
    ["ui_elements", "outside"],
    ["ui_act", "outside"],
    ["android_devices", "control"],
    ["android_screenshot", "outside"],
    ["android_ui_elements", "outside"],
    ["android_act", "outside"],
    ["android_shell", "outside"],
    ["android_install", "outside"],
    ["android_logcat", "outside"],
    ["app_start", "outside"],
    ["app_status", WITHOUT_AN_ID],
    ["app_logs", "outside"],
    ["app_stop", "control"],
    ["list_sandboxes", "control"],
    ["manage_sandbox", "outside"],
    ["swap_sandbox", "outside"],
    ["reshape_sandbox", "outside"],
    ["remove_sandbox", "control"],
    ["sandbox_logs", "outside"],
    ["inspect_sandbox", "outside"],
    ["device_logs", "outside"],
    ["diagnose_sandbox", "control"],
    ["list_stacks", "outside"],
    ["stack_action", "outside"],
    ["stack_logs", "outside"],
    ["stack_inspect", "outside"],
    ["deploy_stack", "outside"],
    ["host_stats", "control"],
    ["ci_runners", "outside"],
    ["ci_runner_action", "control"],
    ["ci_runner_logs", "outside"],
    ["ci_runner_register", "outside"],
    ["ci_runner_remove", "outside"],
    ["installed_apps", "outside"],
    ["app_job", "outside"],
    ["launch_app", "outside"],
    ["install_app", "outside"],
    ["uninstall_app", "outside"],
    ["cancel_app_job", "control"],
    ["os_status", "control"],
    ["os_update", "control"],
    ["os_rollback", "control"],
    ["os_reboot", "control"],
    ["os_channel", "control"],
    ["os_network_status", "outside"],
    ["os_wifi_list", "outside"],
    ["os_wifi_connect", "control"],
    ["os_wifi_forget", "control"],
    ["os_wifi_radio", "control"],
    ["os_sound_status", "outside"],
    ["os_sound_set", "outside"],
    ["os_sound_outputs", "outside"],
    ["os_sound_output", "control"],
    ["os_sound_inputs", "outside"],
    ["os_sound_input_set", "outside"],
    ["os_display_list", "control"],
    ["os_display_set", "control"],
    ["os_keyboard_status", "control"],
    ["os_keyboard_layouts", "control"],
    ["os_keyboard_set", "control"],
    ["os_pointer_status", "control"],
    ["os_pointer_set", "control"],
    ["os_clock_status", "control"],
    ["os_time_zone_set", "control"],
    ["os_drives_list", "outside"],
    ["os_drive_files", "outside"],
    ["os_drive_import", "outside"],
    ["os_drive_eject", "control"],
]);

/**
 * Where one devices tool call's answer comes from: outside unless the table says control, for these arguments where it
 * reads them. `args` undefined is a call whose arguments could not be read.
 */
export const deviceToolProvenance = (tool: string, args: DeviceToolArguments | undefined): ServerProvenance => {
    const entry = DEVICE_TOOL_PROVENANCE.get(tool) ?? "outside";
    if (entry === "control" || entry === "outside") {
        return entry;
    }
    return args !== undefined && entry.control(args) ? "control" : "outside";
};
