import { mkdtempSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_TOOLS } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { projectedOutsideSubset } from "@intentic/sandbox-contract/protocol/tool-schemas/served-tools";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { handleMcpMessage, machineTools } from "./mcp.js";
import { grantWith } from "./device-testing.js";
import { osTools } from "./tools/os/os.js";
import { pastTools } from "./tools/os/past.js";
import { osSettingsTools } from "./tools/os/settings.js";

/* The tools as an MCP call reaches them: what is served, held against the contract, and what only this layer decides. What
   each tool does and which switch it needs is its own file's test. */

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

// The contract's catalogue (policy/devices/device-tools.ts) is what the daemon judges every call by. A tool without a row
// does not compile (device-tool.ts); this holds the rest: no row is a tool this machine lacks, the os_* tools Intentic OS
// alone serves included, and what a row shows the audit are arguments its tool takes, so a renamed one is decided again.
test("the machine serves exactly the contract's catalogue, and a row shows only arguments its tool takes", () => {
    // Any file that exists stands in for Intentic OS's release.json, which is all the os_* tools are built on.
    const release = import.meta.filename;
    const served = new Map([...machineTools(), ...osTools(release), ...osSettingsTools(release), ...pastTools(release)].map((each) => [each.name, each]));
    expect(new Set(served.keys())).toEqual(new Set(Object.keys(DEVICE_TOOLS)));
    for (const [name, row] of Object.entries(DEVICE_TOOLS)) {
        const takes = Object.keys(served.get(name)?.inputSchema["properties"] ?? {});
        const shows = row.shows.map((each) => (typeof each === "string" ? each : "steps" in each ? each.steps : each.argument));
        expect(shows.filter((argument) => !takes.includes(argument)), name).toEqual([]);
    }
});

// A turn on a local model is listed these tools in the JSON Schema llama.cpp reads: one schema it cannot convert fails the
// whole set, and one that could not be held there would be listed as an object of any arguments.
test("every tool is listed to a local model inside what llama.cpp reads", async () => {
    // SAFETY: tools/list always answers { result: { tools } }, each tool with its name and input schema.
    const response = (await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, grantWith("agent"))) as {
        result: { tools: { name: string; inputSchema: object }[] };
    };
    expect(response.result.tools).toHaveLength(machineTools().length);
    expect(projectedOutsideSubset(response.result.tools)).toEqual([]);
});

const deploy = { source: "/tmp/x", name: "shop", composeFile: "compose.yaml", commit: "a".repeat(40) };

// Refused by the schema, before docker or ic is asked anything.
test.each([
    ["an op that is not one", "manage_sandbox", { op: "kill", slug: "work" }, /op/],
    ["more than the published ceiling", "sandbox_logs", { slug: "work", lines: 9000 }, /lines/],
    ["a command inspect_sandbox does not run", "inspect_sandbox", { slug: "work", command: "sh", args: ["-c", "id"] }, /command/],
    ["a stack name docker would read as a flag", "stack_logs", { name: "-v" }, /name/],
    ["an argument the tool does not take", "deploy_stack", { ...deploy, cwd: "/" }, /cwd/],
    ["a compose file outside the pushed folder", "deploy_stack", { ...deploy, composeFile: "../compose.yaml" }, /composeFile/],
    ["a relative path in a container", "stack_inspect", { name: "shop", view: "files", service: "web", path: "relative" }, /path/],
])("%s is a readable refusal, not a run", async (_what, tool, args, said) => {
    const refused = await call(tool, args, grantWith("agent", { programs: "on" }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(said);
});

test("a refused deploy never repeats the registry password it was sent", async () => {
    const refused = await call("deploy_stack", { ...deploy, registries: [{ host: "https://ghcr.io", username: "me", password: "hunter22" }] }, grantWith("agent", { programs: "on" }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/registries/);
    expect(refused.text).not.toContain("hunter22");
});

test("with the write switch off, no file tool changes a file, and the answer names the switch", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const path = join(root, "kept.txt");
    await writeFile(path, "keep me");
    const readOnly = grantWith("agent", { write: "off", roots: root });
    const revision = /Revision ([0-9a-f]{16})/.exec((await call("read_file", { path }, readOnly)).texts[1] ?? "")?.[1];
    for (const [tool, args] of [
        ["write_file", { path, content: "gone", revision }],
        ["edit_file", { path, old_string: "keep", new_string: "lose", revision }],
        ["trash_file", { path }],
        ["write_file", { path: join(root, "new.txt"), content: "x" }],
    ] as const) {
        const refused = await call(tool, args, readOnly);
        expect(refused.isError, tool).toBe(true);
        expect(refused.text, tool).toMatch(/Create and change files/);
    }
    expect(await readdir(root)).toEqual(["kept.txt"]);
    expect(await readFile(path, "utf8")).toBe("keep me");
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

test("a command that fails is a result with its exit code and each stream apart, not a tool error", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "echo out; echo err 1>&2; exit 3", cwd: root }, grantWith("agent", { roots: root }));
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/Exit code 3 \(failed\)/);
    expect(result.text).toContain("--- stdout ---\nout");
    expect(result.text).toContain("--- stderr ---\nerr");
});

test("run_command takes Bash's `timeout` as its timeoutMs, in milliseconds", async () => {
    const root = mkdtempSync(join(tmpdir(), "host-fs-"));
    const result = await call("run_command", { command: "sleep 5", cwd: root, timeout: 300 }, grantWith("agent", { roots: root }));
    expect(result.text).toMatch(/was stopped after/);
});

// A call with nothing in it once meant "apply what is saved now", a restart nobody asked for by name; a field without
// `when` (an older model's `later`, which the schema no longer carries) is not read as "now" either.
test.each([
    ["nothing", {}, /Nothing was changed: give at least one field/],
    ["a field with no `when`", { memoryGib: 12, later: true }, /Nothing was changed/],
    ["a field and `forget`", { memoryGib: 12, forget: true }, /`forget` drops what is saved and takes nothing else/],
])("reshape_sandbox given %s changes nothing and says what to send", async (_what, args, said) => {
    const refused = await call("reshape_sandbox", { slug: "work", ...args }, grantWith("agent"));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(said);
});
