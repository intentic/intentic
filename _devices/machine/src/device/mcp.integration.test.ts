import { mkdirSync, mkdtempSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { agentHome } from "@intentic/local-agent";
import { DEVICE_PROGRAM_TOOLS } from "@intentic/sandbox-contract/policy/device-programs";
import { DEVICE_TOOL_PROVENANCE } from "@intentic/sandbox-contract/policy/devices/device-tool-provenance";
import { projectedOutsideSubset } from "@intentic/sandbox-contract/protocol/tool-schemas/served-tools";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { auditDetail } from "./audit-detail.js";
import { handleMcpMessage, machineTools } from "./mcp.js";
import { grantWith } from "./device-testing.js";
import { osTools } from "./tools/os/os.js";
import { osSettingsTools } from "./tools/os/settings.js";

// `text` is the first block, the one a program reading a tool's answer takes; `texts` is every block, in order.
const call = async (
    name: string,
    args: Record<string, unknown>,
    grant: DeviceScopes,
): Promise<{ text: string; texts: string[]; isError: boolean }> => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, grant)) as {
        result: { content: { text?: string }[]; isError: boolean };
    };
    const texts = response.result.content.map((block) => block.text ?? "");
    return { text: texts[0] ?? "", texts, isError: response.result.isError };
};

test("initialize advertises tools and identifies the agent", async () => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }, grantWith("agent"))) as {
        result: { capabilities: Record<string, unknown>; serverInfo: { name: string } };
    };
    expect(response.result.capabilities).toHaveProperty("tools");
    expect(response.result.serverInfo.name).toBe("intentic-machine");
});

// The contract's one table of which tools carry a program (policy/device-programs.ts) is what the daemon's gate and this
// machine's own switches both read. A tool that can run something is built with `programTool`, which only takes a name in
// that table, and this holds the marked tools equal to the table, so neither side can name a tool the other does not; a
// destructive tool that is neither marked nor listed below fails here too.
test("the tools marked as carrying a program are exactly the contract's table", async () => {
    // SAFETY: tools/list always answers { result: { tools } }, each tool with the annotations toolAnnotations gives it.
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as {
        result: { tools: { name: string; annotations: { destructiveHint: boolean }; carriesProgram?: unknown }[] };
    };
    const carried: readonly string[] = DEVICE_PROGRAM_TOOLS.map((carrier) => carrier.tool);
    const marked = machineTools()
        .filter((tool) => tool.carriesProgram)
        .map((tool) => tool.name);
    expect(new Set(marked)).toEqual(new Set(carried));
    expect(marked).toHaveLength(carried.length);
    // The mark is the machine's own: tools/list says nothing of it.
    expect(response.result.tools.filter((tool) => "carriesProgram" in tool)).toEqual([]);

    // Destructive tools that carry no program, each with why: a new destructive tool that is in neither list fails here.
    const carryNone = new Map([
        ["write_file", "its content is written to a file, not run"],
        ["browser_click", "acts inside a web page"],
        ["browser_type", "acts inside a web page"],
        ["browser_press_key", "acts inside a web page"],
        ["browser_select_option", "acts inside a web page"],
        ["browser_file_upload", "hands a file the roots allow to a web page, nothing run"],
        ["browser_handle_dialog", "answers a web page's own dialog"],
        ["browser_evaluate", "runs JavaScript inside a web page, in the browser's own sandbox"],
        ["android_install", "installs an APK the owner's phone asks to confirm"],
        ["remove_sandbox", "names a sandbox slug and goes to ic; its own switch and the daemon's restart gate decide"],
        ["ci_runner_remove", "names a runner the fleet service found here; it runs the runner's own svc.sh and config.sh, nothing sent"],
        ["uninstall_app", "names an app installed here; its package manager or its own registered uninstaller removes it, nothing sent"],
    ]);
    const destructive = response.result.tools.filter((tool) => tool.annotations.destructiveHint).map((tool) => tool.name);
    expect(destructive.filter((name) => !carried.includes(name) && !carryNone.has(name))).toEqual([]);
    expect([...carryNone.keys()].filter((name) => !destructive.includes(name))).toEqual([]);
});

// The contract's table of which tools answer only this computer's own state (policy/devices/device-tool-provenance.ts)
// is what the daemon's outside-content guard reads to leave a turn unmarked. Every tool this machine serves is decided
// there, the os_* tools Intentic OS alone serves included, and nothing there is a tool it lacks: a new tool fails here
// until it is decided, rather than falling to "outside" unnoticed.
test("every tool the machine serves is decided in the contract's provenance table, and nothing else is", () => {
    // Any file that exists stands in for Intentic OS's release.json, which is all the os_* tools are built on.
    const release = import.meta.filename;
    const served = [...machineTools(), ...osTools(release), ...osSettingsTools(release)].map((tool) => tool.name);
    expect(new Set(served)).toEqual(new Set(DEVICE_TOOL_PROVENANCE.keys()));
});

test("tools/list is the machine's whole surface, and there is no delete", async () => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as { result: { tools: { name: string }[] } };
    const names = response.result.tools.map((tool) => tool.name);
    expect(names).toEqual([
        "describe",
        "run_command",
        "read_file",
        "write_file",
        "edit_file",
        "list_dir",
        "trash_file",
        "list_windows",
        "focus_window",
        "open",
        "clipboard",
        "browser_open",
        "browser_navigate",
        "browser_navigate_back",
        "browser_snapshot",
        "browser_read",
        "browser_wait_for",
        "browser_tabs",
        "browser_click",
        "browser_type",
        "browser_press_key",
        "browser_hover",
        "browser_select_option",
        "browser_file_upload",
        "browser_handle_dialog",
        "browser_screenshot",
        "browser_console",
        "browser_evaluate",
        "browser_frames",
        "device",
        "screenshot",
        "ui_elements",
        "ui_act",
        "android_devices",
        "android_screenshot",
        "android_ui_elements",
        "android_act",
        "android_shell",
        "android_install",
        "android_logcat",
        "app_start",
        "app_status",
        "app_logs",
        "app_stop",
        "list_sandboxes",
        "manage_sandbox",
        "swap_sandbox",
        "reshape_sandbox",
        "remove_sandbox",
        "sandbox_logs",
        "inspect_sandbox",
        "device_logs",
        "diagnose_sandbox",
        "list_stacks",
        "stack_action",
        "stack_logs",
        "stack_inspect",
        "deploy_stack",
        "host_stats",
        "ci_runners",
        "ci_runner_action",
        "ci_runner_logs",
        "ci_runner_register",
        "ci_runner_remove",
        "installed_apps",
        "app_job",
        "launch_app",
        "install_app",
        "uninstall_app",
        "cancel_app_job",
    ]);
    expect(names).not.toContain("delete_file");
    // remove_sandbox is the one exception to "there is no delete", and is not a file tool: it deletes a sandbox
    // behind its own switch, a different grant from anything under the roots.
    expect(names).not.toContain("remove_file");
});

// `items: false` at any depth: zod's closed-tuple form, the one schema llama.cpp's grammar converter refuses.
const closedTuple = (value: unknown): boolean =>
    typeof value === "object" &&
    value !== null &&
    Object.entries(value).some(([key, child]) => (key === "items" && child === false) || closedTuple(child));

// Every tool publishes the schema its arguments are checked against. Asserted structurally so a tool added
// without a schema fails here instead of being advertised as taking anything.
test("tools/list publishes each tool's argument schema, which is the one an arriving call is held to", async () => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as {
        result: { tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] };
    };
    for (const entry of response.result.tools) {
        expect(entry.description.length, entry.name).toBeGreaterThan(0);
        expect(entry.inputSchema["type"], entry.name).toBe("object");
        expect(entry.inputSchema, entry.name).toHaveProperty("properties");
        // One schema llama.cpp cannot convert fails the WHOLE tool set, so a tuple published this way kills every
        // tool-carrying turn on a local model before its first token.
        expect(closedTuple(entry.inputSchema), entry.name).toBe(false);
    }
    const logs = response.result.tools.find((entry) => entry.name === "sandbox_logs");
    const lines = (logs?.inputSchema["properties"] as { lines: { maximum: number; description: string } } | undefined)?.lines;
    // The ceiling the model is told is the ceiling it is held to, below: one number, not two.
    expect(lines?.maximum).toBe(2000);
    expect(lines?.description).toContain("maximum 2000");
});

test("an argument the schema does not accept is a readable result, and nothing is looked at", async () => {
    const badOp = await call("manage_sandbox", { op: "kill", slug: "work" }, grantWith("agent"));
    expect(badOp.isError).toBe(true);
    expect(badOp.text).toMatch(/op/);
    const badSwap = await call("swap_sandbox", { op: "remove", slug: "work" }, grantWith("agent"));
    expect(badSwap.isError).toBe(true);
    // Past the published ceiling, refused rather than quietly trimmed.
    const tooMany = await call("sandbox_logs", { slug: "work", lines: 9000 }, grantWith("agent"));
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toMatch(/lines/);
    // A slug reaches ic's command line as a positional: one ic would read as a flag is refused before ic runs.
    const flagSlug = await call("diagnose_sandbox", { slug: "--help" }, grantWith("agent"));
    expect(flagSlug.isError).toBe(true);
    expect(flagSlug.text).toBe('"--help" is not a sandbox slug; list_sandboxes names them.');
    // A read inspect_sandbox does not run is refused, naming what it does run, before ic is asked.
    const notARead = await call("inspect_sandbox", { slug: "work", command: "agents", args: ["message", "glad-falcon-puep", "hi"] }, grantWith("agent"));
    expect(notARead.isError).toBe(true);
    expect(notARead.text).toMatch(/does not run agents message.*Allowed: agents ls, show, find or bundle/);
    const notACommand = await call("inspect_sandbox", { slug: "work", command: "sh", args: ["-c", "id"] }, grantWith("agent"));
    expect(notACommand.isError).toBe(true);
    expect(notACommand.text).toMatch(/command/);
    const tooManyWords = await call("inspect_sandbox", { slug: "work", command: "agents", args: Array.from({ length: 25 }, () => "x") }, grantWith("agent"));
    expect(tooManyWords.isError).toBe(true);
    const noPath = await call("read_file", { path: "" }, grantWith("agent"));
    expect(noPath.isError).toBe(true);
});

// The stack tools hold their arguments to the contract's own schemas and their switches before docker is asked
// anything, so none of these reaches an engine.
test("the stack tools take only the contract's ops and arguments, and name the switch that is off", async () => {
    const down = await call("stack_action", { name: "shop", op: "down" }, grantWith("agent"));
    expect(down.isError).toBe(true);
    expect(down.text).toMatch(/op/);
    const flagName = await call("stack_logs", { name: "-v" }, grantWith("agent"));
    expect(flagName.isError).toBe(true);
    expect(flagName.text).toMatch(/name/);
    const tooMany = await call("stack_logs", { name: "shop", tail: 5001 }, grantWith("agent"));
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toMatch(/tail/);
    const deploy = { source: "/tmp/x", name: "shop", composeFile: "compose.yaml", commit: "a".repeat(40) };
    const extra = await call("deploy_stack", { ...deploy, cwd: "/" }, grantWith("agent", { programs: "on" }));
    expect(extra.isError).toBe(true);
    expect(extra.text).toMatch(/cwd/);
    const climbing = await call("deploy_stack", { ...deploy, composeFile: "../compose.yaml" }, grantWith("agent", { programs: "on" }));
    expect(climbing.isError).toBe(true);
    expect(climbing.text).toMatch(/composeFile/);

    const unread = await call("list_stacks", {}, grantWith("agent", { shell: "off" }));
    expect(unread.isError).toBe(true);
    expect(unread.text).toMatch(/Run commands.*switched off/);
    const inspect = { name: "shop", view: "files", service: "web" };
    for (const path of ["relative", "/bad\0path", "/".repeat(4097)]) {
        const invalid = await call("stack_inspect", { ...inspect, path }, grantWith("agent", { shell: "off" }));
        expect(invalid.isError).toBe(true);
        expect(invalid.text).toContain("path");
    }
    const blocked = await call("stack_inspect", { ...inspect, path: "/" }, grantWith("agent", { shell: "off" }));
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toMatch(/Run commands.*switched off/);
    const unmeasured = await call("host_stats", {}, grantWith("agent", { shell: "off" }));
    expect(unmeasured.isError).toBe(true);
    expect(unmeasured.text).toMatch(/Run commands.*switched off/);
    // A registry outside the contract's host shape, and a managed field this agent does not know, are refused unread.
    const badHost = await call("deploy_stack", { ...deploy, registries: [{ host: "https://ghcr.io", username: "me", password: "hunter22" }] }, grantWith("agent", { programs: "on" }));
    expect(badHost.isError).toBe(true);
    expect(badHost.text).toMatch(/registries/);
    expect(badHost.text).not.toContain("hunter22");
    const unsent = await call("deploy_stack", deploy, grantWith("agent"));
    expect(unsent.isError).toBe(true);
    expect(unsent.text).toMatch(/Run programs this sandbox sends.*switched off/);
});

// A notification expects no answer; replying to one is a protocol violation the client reports as noise.
test("a notification is handled and answered with nothing", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, grantWith("agent"))).toBeUndefined();
});

test("an unsupported method is a JSON-RPC error, not a crash", async () => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 3, method: "resources/list" }, grantWith("agent"))) as { error: { code: number } };
    expect(response.error.code).toBe(-32601);
});

test("a refused scope comes back as a readable tool RESULT, not a transport error", async () => {
    const refused = await call("run_command", { command: "whoami" }, grantWith("agent", { shell: "off" }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/Run commands.*switched off/);
    // A diagnosis is a way of seeing, like the logs: either switch opens it, neither refuses it before ic runs.
    const undiagnosed = await call("diagnose_sandbox", { slug: "work" }, grantWith("agent", { shell: "off", sandboxes: "off" }));
    expect(undiagnosed.isError).toBe(true);
    expect(undiagnosed.text).toMatch(/Manage sandboxes on this device.*switched off/);
    // Reading another sandbox's records is a way of seeing too, gated the same way.
    const uninspected = await call(
        "inspect_sandbox",
        { slug: "work", command: "diagnostics", args: ["errors"] },
        grantWith("agent", { shell: "off", sandboxes: "off" }),
    );
    expect(uninspected.isError).toBe(true);
    expect(uninspected.text).toMatch(/Manage sandboxes on this device.*switched off/);
});

test("writing outside the allowed folders is refused", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const refused = await call("write_file", { path: "/etc/intentic-test", content: "x" }, grantWith("agent", { roots: root }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/outside the folders/);
});

test("a write says whether it created or replaced, and replacing takes the revision a read answered with", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const path = join(root, "notes", "todo.txt");
    const created = await call("write_file", { path, content: "hello" }, grantWith("agent", { roots: root }));
    expect(created.text).toMatch(/^Created /);
    const blind = await call("write_file", { path, content: "hello again" }, grantWith("agent", { roots: root }));
    expect(blind.isError).toBe(true);
    expect(blind.text).toMatch(/already exists\. Read it first/);
    const revision = /Revision ([0-9a-f]{16})/.exec((await call("read_file", { path }, grantWith("agent", { roots: root }))).texts[1] ?? "")?.[1];
    const overwritten = await call("write_file", { path, content: "hello again", revision }, grantWith("agent", { roots: root }));
    expect(overwritten.text).toMatch(/^Overwrote /);
    expect((await call("read_file", { path }, grantWith("agent", { roots: root }))).text).toBe("hello again");
});

// The setup import reads files through this tool from the sandbox (migrations/host-scan.ts) and takes the first text
// block as the file: the note has to ride in a block of its own.
test("read_file answers with the file's text alone in its first block, and the note after it", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const path = join(root, "config.yaml");
    await writeFile(path, "model: big\n");
    const read = await call("read_file", { path }, grantWith("agent", { roots: root }));
    expect(read.isError).toBe(false);
    expect(read.texts).toEqual(["model: big\n", expect.stringMatching(/^All 1 line\. Revision [0-9a-f]{16}: /)]);
});

test("edit_file changes one exact piece of a file, on the revision it was read at", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const path = join(root, "app.ts");
    await writeFile(path, "const port = 3000;\n");
    const revision = /Revision ([0-9a-f]{16})/.exec((await call("read_file", { path }, grantWith("agent", { roots: root }))).texts[1] ?? "")?.[1];
    const edited = await call("edit_file", { path, old_string: "3000", new_string: "4000", revision }, grantWith("agent", { roots: root }));
    expect(edited.text).toMatch(/^Edited /);
    expect(await readFile(path, "utf8")).toBe("const port = 4000;\n");
    const refused = await call("edit_file", { path, old_string: "4000", new_string: "5000", revision }, grantWith("agent", { write: "off", roots: root }));
    expect(refused.text).toMatch(/Create and change files/);
});

// What a runtime may run side by side (read-only) and what it must treat as able to lose something. Every other tool
// is a `write`: it changes something that can be put back.
test("every tool says what a call can do to the device", async () => {
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as {
        result: { tools: { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[] };
    };
    const tools = response.result.tools;
    expect(tools.filter((entry) => entry.annotations.readOnlyHint).map((entry) => entry.name)).toEqual([
        "describe",
        "read_file",
        "list_dir",
        "list_windows",
        "browser_snapshot",
        "browser_read",
        "browser_wait_for",
        "browser_screenshot",
        "browser_console",
        "screenshot",
        "ui_elements",
        "android_devices",
        "android_screenshot",
        "android_ui_elements",
        "android_logcat",
        "app_status",
        "app_logs",
        "list_sandboxes",
        "sandbox_logs",
        "inspect_sandbox",
        "device_logs",
        "diagnose_sandbox",
        "list_stacks",
        "stack_logs",
        "stack_inspect",
        "host_stats",
        "ci_runners",
        "ci_runner_logs",
        "installed_apps",
        "app_job",
    ]);
    expect(tools.filter((entry) => entry.annotations.destructiveHint).map((entry) => entry.name)).toEqual([
        "run_command",
        "write_file",
        "open",
        "clipboard",
        "browser_click",
        "browser_type",
        "browser_press_key",
        "browser_select_option",
        "browser_file_upload",
        "browser_handle_dialog",
        "browser_evaluate",
        "device",
        "ui_act",
        "android_act",
        "android_shell",
        "android_install",
        "app_start",
        "remove_sandbox",
        "ci_runner_remove",
        "uninstall_app",
    ]);
});

test("trash moves the file somewhere recoverable instead of deleting it", async () => {
    // The file must share a filesystem with the real trash for files.ts's rename to work: Bun's homedir() ignores a
    // stubbed $HOME, and a container job's $HOME (bind mount) and tmpdir() (image layer) are two devices.
    const home = agentHome("machine").dir;
    mkdirSync(home, { recursive: true });
    const root = mkdtempSync(join(home, "test-trash-"));
    const path = join(root, "doomed.txt");
    await writeFile(path, "keep me");
    const trashed = await call("trash_file", { path }, grantWith("agent", { roots: root }));
    const moved = /to (.+?)\. It is recoverable/.exec(trashed.text)?.[1];
    try {
        expect(trashed.isError, trashed.text).toBe(false);
        // An absolute path, which is the claim the message makes ("to <path>. It is recoverable") and the part a
        // reader would act on.
        expect(moved).toMatch(/^\//);
        expect(await readFile(moved ?? "", "utf8")).toBe("keep me");
    } finally {
        await rm(root, { recursive: true, force: true });
        if (moved !== undefined) {
            await rm(dirname(moved), { recursive: true, force: true });
        }
    }
});

test("trashing needs the write permission, like any other change to the user's files", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const path = join(root, "doomed.txt");
    await writeFile(path, "keep me");
    const refused = await call("trash_file", { path }, grantWith("agent", { write: "off", roots: root }));
    expect(refused.isError).toBe(true);
    expect(await readFile(path, "utf8")).toBe("keep me");
});

test("a command that fails is a result with its exit code, not a tool error", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "exit 3", cwd: root }, grantWith("agent", { roots: root }));
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/Exit code 3 \(failed\)/);
});

test("a command's output comes back on the stream it was written to", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "echo out; echo err 1>&2", cwd: root }, grantWith("agent", { roots: root }));
    expect(result.text).toContain("--- stdout ---\nout");
    expect(result.text).toContain("--- stderr ---\nerr");
});

test("a command cannot escape the allowed folders by its working directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const refused = await call("run_command", { command: "ls", cwd: "/etc" }, grantWith("agent", { roots: root }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/outside the folders/);
});

test("a command waiting for input dies on the timeout with an explanation instead of hanging", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "read -r line", cwd: root, timeoutMs: 1500 }, grantWith("agent", { roots: root }));
    // Either the shell reads EOF from the closed stdin (fast, exit code) or the deadline kills it: both are
    // answers the agent can act on, neither is a hang.
    expect(result.text).toMatch(/Exit code|killed after/);
});

test("run_command takes Bash's `timeout` as its timeoutMs, in milliseconds", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "sleep 5", cwd: root, timeout: 300 }, grantWith("agent", { roots: root }));
    expect(result.text).toMatch(/was stopped after/);
});

test("describe names the shell, the home and the boundary: what the agent needs before its first command", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const described = await call("describe", {}, grantWith("agent", { roots: root }));
    expect(described.text).toContain("Shell for run_command:");
    expect(described.text).toContain(root);
    expect(described.text).toMatch(/Permissions: run commands on/);
});

// Decided on this machine before adb or a phone is looked for, so these hold on a computer with neither.
test("the Android tools answer a switched-off scope, or a command that would lose something, as a readable refusal", async () => {
    const shell = await call("android_shell", { command: "pm uninstall com.example.app" }, grantWith("agent", { destructive: "off", programs: "off" }));
    expect(shell.isError).toBe(true);
    expect(shell.text).toMatch(/^Refused: on the phone this command would uninstall an app, and "Run destructive commands" is switched off/);
    const driven = await call("android_act", { action: "home" }, grantWith("agent", { control: "off" }));
    expect(driven.isError).toBe(true);
    expect(driven.text).toMatch(/Use the mouse and keyboard/);
    const watched = await call("android_screenshot", {}, grantWith("agent", { screen: "off" }));
    expect(watched.text).toMatch(/See the screen/);
    const badAction = await call("android_act", { action: "power" }, grantWith("agent"));
    expect(badAction.isError).toBe(true);
    expect(badAction.text).toMatch(/action/);
});

test("an unknown tool answers plainly rather than throwing", async () => {
    const missing = await call("format_c_drive", {}, grantWith("agent"));
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/no tool called/);
});

// A reshape with nothing to change is refused as a readable RESULT, the same shape a wrong op or a
// switched-off scope comes back in.
test("reshape_sandbox refuses an empty ask as a readable result, not a transport fault", async () => {
    // A call with nothing in it once meant "apply what is saved now", a restart nobody asked for by name. It changes
    // nothing now, and says what to send instead.
    const empty = await call("reshape_sandbox", { slug: "work" }, grantWith("agent"));
    expect(empty.isError).toBe(true);
    expect(empty.text).toMatch(/Nothing was changed: give at least one field/);
    // A field without `when` (an older model's `later`, which the schema no longer carries) is refused the same way,
    // rather than read as "now".
    const untimed = await call("reshape_sandbox", { slug: "work", memoryGib: 12, later: true }, grantWith("agent"));
    expect(untimed.isError).toBe(true);
    expect(untimed.text).toMatch(/Nothing was changed/);
    const tangled = await call("reshape_sandbox", { slug: "work", memoryGib: 12, forget: true }, grantWith("agent"));
    expect(tangled.isError).toBe(true);
    expect(tangled.text).toMatch(/`forget` drops what is saved and takes nothing else/);
    // A malformed cap is caught by the schema before the machine is touched: whole GiB, whole cores.
    const fractional = await call("reshape_sandbox", { slug: "work", cpus: 1.5 }, grantWith("agent"));
    expect(fractional.isError).toBe(true);
    expect(fractional.text).toMatch(/cpus/i);
    // Scope refusal names the switch, like every other sandbox tool.
    const refused = await call("reshape_sandbox", { slug: "work", memoryGib: 12, when: "nextRestart" }, grantWith("agent", { sandboxes: "off" }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/Manage sandboxes on this device/);
});

// What the audit log records of a call's arguments: typed text and a password are cut to their length, since the record
// is a file on the machine anyone at it can read, and everything else is kept so the owner can see what ran.
test("the audit record keeps a Wi-Fi password's length, never the password", () => {
    expect(JSON.parse(auditDetail("os_wifi_connect", { ssid: "Office", password: "correct horse" }))).toEqual({ ssid: "Office", password: "<13 characters>" });
    // A managed deploy's rendered .env and registry logins are logged as how much they held.
    const deployed = auditDetail("deploy_stack", { name: "shop", env: "DB_PASSWORD=hunter22\n", registries: [{ host: "ghcr.io", username: "me", password: "hunter22" }] });
    expect(JSON.parse(deployed)).toEqual({ name: "shop", env: "<21 characters>", registries: "<1 entries>" });
    expect(auditDetail("stack_logs", { name: "shop", env: "not a secret here" })).toContain("not a secret here");
    expect(auditDetail("os_wifi_connect", { ssid: "Café: Guest" })).toBe(JSON.stringify({ ssid: "Café: Guest" }));
    // The redactions already there still hold beside it.
    expect(JSON.parse(auditDetail("device", { action: "type", text: "hunter22" }))).toEqual({ action: "type", text: "<8 characters>" });
    expect(JSON.parse(auditDetail("ui_act", { element: "kd3", action: "set_value", value: "hunter22" }))).toMatchObject({ value: "<8 characters>" });
    expect(auditDetail("device", { action: "key", text: "ctrl+c" })).toContain("ctrl+c");
    // Text typed into a web page, and a prompt's answer, are as likely to be a password.
    expect(JSON.parse(auditDetail("browser_type", { target: "e1", text: "hunter22", submit: true }))).toEqual({ target: "e1", text: "<8 characters>", submit: true });
    expect(JSON.parse(auditDetail("browser_handle_dialog", { accept: true, promptText: "hunter22" }))).toEqual({ accept: true, promptText: "<8 characters>" });
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: a tool whose schema could not be
// held there would be listed as an object of any arguments, its parameters' names and types lost to the model.
test("every tool is listed to a local model inside what llama.cpp reads", async () => {
    // SAFETY: tools/list always answers { result: { tools } }, each tool with its name and input schema.
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as {
        result: { tools: { name: string; inputSchema: object }[] };
    };
    expect(response.result.tools.length).toBeGreaterThan(10);
    expect(projectedOutsideSubset(response.result.tools)).toEqual([]);
});
