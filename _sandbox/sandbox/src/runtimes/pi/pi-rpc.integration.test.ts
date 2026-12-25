import { getEventListeners } from "node:events";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piEndpointFiles } from "./pi-endpoint.js";
import { type PiLaunch, piSpawner, type PiProcess, type PiStarted, versionAtLeast } from "./pi-rpc.js";

// The transport over a real child speaking Pi's JSONL protocol: a script that answers every command at once, except a
// `hold`, which it answers only once a `release` arrives, and a `seen`, which answers with every command type it was sent.

const FAKE_PI = `
if (process.argv.includes("--version")) {
    // A Node crash signs its trace with Node's own version.
    if (process.env.FAKE_PI_VERSION === "crash") {
        process.stderr.write("SyntaxError\\n\\nNode.js v24.1.0\\n");
        process.exit(1);
    }
    process.stdout.write(process.env.FAKE_PI_VERSION ?? "");
    process.exit(0);
}
// Noise on stdout that happens to be JSON is not a frame.
process.stdout.write("null\\n");
const held = [];
const seen = [];
let buffer = "";
const answer = (id, data) => process.stdout.write(JSON.stringify({ type: "response", id, success: true, ...(data === undefined ? {} : { data }) }) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\\n"); at !== -1; at = buffer.indexOf("\\n")) {
        const command = JSON.parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 1);
        seen.push(command.type);
        if (command.type === "hold") {
            held.push(command.id);
            continue;
        }
        if (command.type === "release") {
            for (const id of held.splice(0)) {
                answer(id, "late");
            }
        }
        answer(command.id, command.type === "seen" ? seen : command.type === "argv" ? process.argv.slice(2) : command.type === "env" ? process.env[command.name] : undefined);
    }
});
`;

let dir: string;
let proc: PiProcess & Partial<PiStarted>;
let exited: Promise<void>;

const start = async (launch: Omit<PiLaunch, "cwd"> = {}, env = ""): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    exited = promise;
    proc = await piSpawner(join(dir, "sessions"))({ command: `${process.execPath} ${join(dir, "fake-pi.mjs")}`, env }, { cwd: dir, ...launch }, {
        onEvent: () => {},
        onExit: () => resolve(),
    });
};

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pi-rpc-"));
    writeFileSync(join(dir, "fake-pi.mjs"), FAKE_PI);
});

afterEach(async () => {
    proc.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
});

test("a request whose signal aborts rejects with its reason, and the answer that comes later reaches nobody", async () => {
    await start();
    const controller = new AbortController();
    const held = proc.request({ type: "hold" }, controller.signal);
    controller.abort(new Error("gave up"));
    await expect(held).rejects.toThrow("gave up");
    // Pi answers the held command first, then this one: the late answer finds no waiter and this request gets its own.
    expect(await proc.request({ type: "release" })).toEqual({ success: true });
});

// A caller's signal can outlive many requests (a turn's), so an answered one must take its listener off it.
test("a request whose signal had already aborted is never written, and an answered one leaves no listener on its signal", async () => {
    await start();
    await expect(proc.request({ type: "never" }, AbortSignal.abort(new Error("stopped first")))).rejects.toThrow("stopped first");
    const controller = new AbortController();
    expect(await proc.request({ type: "seen" }, controller.signal)).toEqual({ success: true, data: ["seen"] });
    expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});

// The argv entry after a flag, read off what the process was started with.
const after = (argv: readonly string[], flag: string): string | undefined => argv[argv.indexOf(flag) + 1];

test("a turn's Pi reads the daemon's instructions and skills from its flags, its own discovery off", async () => {
    await start({ instructions: { replace: "You are terse.", append: "Be brief." }, skills: [join(WORKSPACE_ROOT, ".agents", "skills", "github")] });
    // SAFETY: the fake answers `argv` with its own process.argv tail, an array of strings.
    const argv = (await proc.request({ type: "argv" })).data as string[];
    expect(argv).toEqual(expect.arrayContaining(["--mode", "rpc", "--no-context-files", "--no-skills"]));
    expect(readFileSync(after(argv, "--system-prompt") ?? "", "utf8")).toBe("You are terse.");
    expect(readFileSync(after(argv, "--append-system-prompt") ?? "", "utf8")).toBe("Be brief.");
    expect(after(argv, "--skill")).toBe(join(WORKSPACE_ROOT, ".agents", "skills", "github"));
    expect(readFileSync(after(argv, "-e") ?? "", "utf8")).toContain("registerTool");
});

const TOOLS = [{ name: "omen", url: "http://127.0.0.1:4000/mcp/omen", token: "lease" }];

test.each([
    ["0.84.4", "0.84.4", []],
    ["crash", undefined, []],
    ["1.2.0", "1.2.0", TOOLS],
])("a Pi answering --version with %s gets the turn's servers only where it has built-in MCP, and says which it is", async (answers, version, mounted) => {
    await start({ tools: TOOLS }, `FAKE_PI_VERSION=${answers}`);
    expect([proc.version, proc.mcpMounted]).toEqual([version, mounted.length > 0]);
    // SAFETY: the fake answers `env` with the variable's value, which the spawner always sets.
    const file = (await proc.request({ type: "env", name: "INTENTIC_PI_TURN" })).data as string;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcp: mounted });
    // On the card's own sign-in Pi keeps its own config directory.
    expect((await proc.request({ type: "env", name: "PI_CODING_AGENT_DIR" })).data).toBe(process.env["PI_CODING_AGENT_DIR"]);
});

test("an endpoint turn's Pi reads a config directory of the turn's own, lists only the tools it was given, and stays offline", async () => {
    proc.kill();
    await exited;
    const agentDir = piEndpointFiles({
        config: { baseUrl: "http://127.0.0.1:11434", protocol: "openai", apiKey: "k" },
        row: { id: "qwen3.5:9b", label: "Qwen 3.5 9B", contextWindow: 32_768 },
        server: { kind: "ollama" },
        profile: "lean",
    });
    await start({ agentDir, allowTools: ["read", "bash", "mcp__*"], offline: true, outputRepair: "full" });
    // SAFETY: the fake answers `argv` with its own process.argv tail, an array of strings.
    const argv = (await proc.request({ type: "argv" })).data as string[];
    expect(after(argv, "--tools")).toBe("read,bash,mcp__*");
    expect(argv).toContain("--offline");
    // SAFETY: the fake answers `env` with the variable's value, which the spawner sets for a turn with an agent dir.
    const config = (await proc.request({ type: "env", name: "PI_CODING_AGENT_DIR" })).data as string;
    expect(config).toMatch(/intentic-pi-[^/]+\/agent$/u);
    expect(JSON.parse(readFileSync(join(config, "models.json"), "utf8"))).toEqual(agentDir.models);
    expect(JSON.parse(readFileSync(join(config, "settings.json"), "utf8"))).toEqual(agentDir.settings);
    // SAFETY: as above, the per-turn file's path.
    const file = (await proc.request({ type: "env", name: "INTENTIC_PI_TURN" })).data as string;
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ outputRepair: "full" });
});

// What the extension does with the socket the turn file names: one POST, one JSON answer back.
const post = (socketPath: string, path: string, body: object): Promise<object> =>
    new Promise((resolve, reject) => {
        const sent = httpRequest({ socketPath, path, method: "POST" }, (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            // SAFETY: every hook endpoint answers a JSON object (hook-socket.ts HookAnswer).
            response.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as object));
        });
        sent.on("error", reject);
        sent.end(JSON.stringify(body));
    });

test("the turn's hook socket is open before Pi starts, named in the per-turn file, and closed with the process", async () => {
    await start({ hooks: { "/tool-call": { answer: () => ({ block: true, reason: "no" }), unreadable: { block: true } } } });
    // SAFETY: the fake answers `env` with the variable's value, which the spawner always sets.
    const file = (await proc.request({ type: "env", name: "INTENTIC_PI_TURN" })).data as string;
    // SAFETY: the spawner writes the turn file as a PiTurnFile.
    const socket = (JSON.parse(readFileSync(file, "utf8")) as { hooks?: string }).hooks ?? "";
    expect(await post(socket, "/tool-call", { tool: "bash" })).toEqual({ block: true, reason: "no" });
    proc.kill();
    await exited;
    await expect(post(socket, "/tool-call", { tool: "bash" })).rejects.toThrow();
});

test.each([
    ["0.99.0", true],
    ["pi 1.0.3", true],
    ["0.98.12", false],
    [undefined, false],
])("%s is at or past 0.99.0: %p", (version, past) => {
    expect(versionAtLeast(version, [0, 99, 0])).toBe(past);
});
