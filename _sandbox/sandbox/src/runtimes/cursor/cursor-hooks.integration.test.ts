import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { json } from "node:stream/consumers";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { pesel } from "@intentic/privacy-detect/testing";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { CallAsk } from "../../agent/person/person.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { createLogger } from "../../logger.js";
import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import { AMBIGUOUS_TURN } from "../daemon-tools/policy-gate.js";
import { unshieldedCommand } from "./cursor-hook-script.js";
import { createCursorHookService, type CursorHookShield, LIST_HOOKS } from "./cursor-hooks.js";
import { anotherDaemon, closeHooks, gateSaying, hookedTurn, type HookRig, ran, shell, startHooks } from "./cursor-hooks.testing.js";
import { cursorHookShield } from "./cursor-shield.js";
import type { CursorOwner } from "./turn/cursor-approvals.js";
import { cursorSecrets } from "./turn/cursor-secrets.js";

// Cursor's turn hooks end to end: the generated script runs as a real child process, not a stub. Cursor itself reading
// /etc/cursor/hooks.json is the one part no test here can drive; the file's content is pinned instead. How a call is
// judged once it is placed is the policy gate's own suite (runtimes/daemon-tools/policy-gate.test.ts).

afterEach(closeHooks);

const denied = (reason: unknown) => ({ permission: "deny", agent_message: reason, user_message: reason });
const refusedOnAccountOf = (words: string) => expect.objectContaining({ permission: "deny", agent_message: expect.stringContaining(words) });
const MINE = { conversation_id: "agent-1" };

describe("the command gate", () => {
    test("a turn's denial reaches Cursor in both messages, and one that failed refuses the command too", async () => {
        const { hooks, ask } = await startHooks();
        hooks.register(hookedTurn({ gate: gateSaying({ allow: false, reason: "Deleting files needs your approval." }) }));
        expect(await ask("gate", { ...MINE, command: "rm -rf build" })).toEqual(denied("Deleting files needs your approval."));
        const failing: CommandGuard = {
            enforcing: true,
            // eslint-disable-next-line require-yield
            async *consult() {
                throw new Error("the card store is unwritable");
            },
        };
        hooks.register(hookedTurn({ conversationId: "agent-2", gate: failing }));
        expect(await ask("gate", { conversation_id: "agent-2", command: "rm -rf build" })).toEqual(
            denied("The command guard failed (the card store is unwritable), so this command was refused."),
        );
    });

    // What the gate says about an allowed command (where an install writes) goes to the agent, and the shell's own cwd
    // goes to the gate, the same two things Claude Code's hook carries.
    test("an allowed command's note reaches the agent, and the shell's cwd reaches the gate", async () => {
        const { hooks, ask } = await startHooks();
        const asked: { command: string; cwd: string | undefined }[] = [];
        hooks.register(hookedTurn({ gate: gateSaying({ allow: true, context: "This install writes to this conversation's own copy." }, asked) }));
        expect(await ask("gate", { ...MINE, command: "pnpm add zod", cwd: "/work/video" })).toEqual({
            permission: "allow",
            agent_message: "This install writes to this conversation's own copy.",
        });
        expect(asked).toEqual([{ command: "pnpm add zod", cwd: "/work/video" }]);
    });

    // No turn live at all is a Cursor process this daemon never started (the owner's own), which no turn's rules govern.
    test("a call goes to the turn it names, else the only one live; several live and none named is refused, none live allowed", async () => {
        const { hooks, ask } = await startHooks();
        const consult = (id?: string) => ask("gate", { command: "rm -rf build", ...(id === undefined ? {} : { conversation_id: id }) });
        expect(await consult("someone")).toEqual({ permission: "allow" });
        const retire = hooks.register(hookedTurn());
        const retireReplacement = hooks.register(hookedTurn({ gate: gateSaying({ allow: false, reason: "Replacement gate" }) }));
        // An older registration retiring leaves the one that replaced it.
        retire();
        expect(await consult()).toEqual(denied("Replacement gate"));
        hooks.register(hookedTurn({ conversationId: "agent-2" }));
        expect(await consult("agent-2")).toEqual({ permission: "allow" });
        expect(await consult("someone")).toEqual(denied(AMBIGUOUS_TURN));
        expect(await ask("pre-tool", { conversation_id: "someone", tool_name: "Read", tool_input: { file_path: "/x" } })).toEqual(denied(AMBIGUOUS_TURN));
        expect(await ask("mcp", { conversation_id: "someone", mcp_server_name: "browser", tool_name: "click" })).toEqual(denied(AMBIGUOUS_TURN));
        retireReplacement();
        // agent-2 alone is live again, and answers for a call naming the retired one.
        expect(await consult("agent-1")).toEqual({ permission: "allow" });
    });
});

// Both name what this sandbox holds (credentials; the role and the workspace's own rules), so neither may reach a Cursor
// process this daemon did not start, not even with one turn running to guess at.
test("a turn's environment and standing instructions go to its exact id alone, and are gone once it retires", async () => {
    const { hooks, ask } = await startHooks();
    const env = { DISCORD_BOT_TOKEN_DISCORD: "fake-token", INTENTIC_ROLE: "release-editor" };
    const retire = hooks.register(hookedTurn({ cliEnv: env, systemAppend: "The workspace forbids force pushes." }));
    expect(await ask("session-env", MINE)).toEqual({ env });
    expect(await ask("prompt", { ...MINE, prompt: "ship it" })).toEqual({ continue: true, additional_context: "The workspace forbids force pushes." });
    for (const other of [{ conversation_id: "someone" }, {}]) {
        expect(await ask("session-env", other)).toEqual({ env: {} });
        expect(await ask("prompt", other)).toEqual({ continue: true });
    }
    retire();
    expect(await ask("session-env", MINE)).toEqual({ env: {} });
    // An absent key, not a blank one: Cursor's own prompt stays as it was when there is nothing to add.
    hooks.register(hookedTurn({ systemAppend: "" }));
    expect(await ask("prompt", MINE)).toEqual({ continue: true });
});

describe("the hooks file", () => {
    test("promises exactly the shape Cursor is documented to read, every hook that can refuse failing closed", async () => {
        const { script, hooksFile } = await startHooks();
        // As long as a person may take to answer: this daemon's agents may outlive it.
        const hook = (mode: string, failClosed: boolean) => [{ command: `node ${JSON.stringify(script)} ${mode}`, failClosed, timeout: 3_600 }];
        expect(JSON.parse(readFileSync(hooksFile, "utf8"))).toEqual({
            version: 1,
            hooks: {
                sessionStart: hook("session-env", false),
                beforeSubmitPrompt: hook("prompt", false),
                beforeShellExecution: hook("gate", true),
                preToolUse: hook("pre-tool", true),
                beforeMCPExecution: hook("mcp", true),
                beforeReadFile: hook("read", true),
                afterFileEdit: hook("edited", false),
            },
        });
    });

    // An older build's file, or another daemon's, would let a shielded turn's reads, or a listed turn's MCP calls, past.
    test("covers a shielded or a listed turn only while it names this daemon's script for each hook they need", async () => {
        const { hooks, script, hooksFile } = await startHooks();
        expect([await hooks.covers(), await hooks.covers(LIST_HOOKS)]).toEqual([true, true]);
        const entry = [{ command: `node ${JSON.stringify(script)} gate` }];
        writeFileSync(hooksFile, JSON.stringify({ version: 1, hooks: { beforeShellExecution: entry, preToolUse: entry } }));
        expect([await hooks.covers(), await hooks.covers(LIST_HOOKS)]).toEqual([false, false]);
        await hooks.close();
        expect(await hooks.covers(["preToolUse"])).toBe(false);
    });

    // A daemon's test run in the live sandbox named its own script here, then deleted it with its temp folder: the gates
    // fail closed, so every tool call of every Cursor turn was refused until the next boot (2026-12-22).
    test("naming a daemon that is gone gets this daemon's hooks back; one still answering, or no daemon's, is left", async () => {
        const { hooks, hooksFile } = await startHooks();
        const other = await anotherDaemon();
        const theirs = readFileSync(hooksFile, "utf8");
        await hooks.reclaim();
        expect(readFileSync(hooksFile, "utf8")).toBe(theirs);
        await other.hooks.close();
        await hooks.reclaim();
        expect(await hooks.covers()).toBe(true);
        const company = JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: "/opt/company/audit.sh" }] } });
        writeFileSync(hooksFile, company);
        await hooks.reclaim();
        expect(readFileSync(hooksFile, "utf8")).toBe(company);
    });
});

test("restarting over a socket a dead daemon left behind still binds", async () => {
    const { dir } = await startHooks();
    const second = createCursorHookService(dir, createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" }));
    await second.start();
    expect(second.ready()).toBe(true);
    await second.close();
});

// The script's own fallback is the harmless answer, for the owner's own Cursor; a call from a turn the daemon lists as
// live is refused instead, since the harmless answer would let it past the rules, the list and the shield.
test("a hook the daemon cannot answer refuses a live turn's call, and lets any other caller's through", async () => {
    const { hooks, dir, script, ask } = await startHooks();
    hooks.register(hookedTurn());
    await waitFor(() => expect(JSON.parse(readFileSync(join(dir, "intentic-live-turns.json"), "utf8"))).toEqual(["agent-1"]), SETTLES);
    rmSync(join(dir, "command-guard.sock"));
    const calls = {
        gate: { command: "ls" },
        "pre-tool": { tool_name: "Write", tool_input: { file_path: "/x" } },
        mcp: { mcp_server_name: "crm", tool_name: "list" },
        read: { file_path: "/x", content: "y" },
    };
    for (const [mode, call] of Object.entries(calls)) {
        expect(await ask(mode, { ...MINE, ...call })).toMatchObject({ permission: "deny", user_message: expect.stringContaining("could not be reached") });
        const harmless = await ask(mode, { conversation_id: "owner-cursor", ...call });
        expect(harmless).toEqual(mode === "pre-tool" ? {} : { permission: "allow" });
    }
    expect(await ask("session-env", MINE)).toEqual({});
    expect(await ask("prompt", MINE)).toEqual({ continue: true });
    expect(JSON.parse((await ran("node", [script, "gate"], { stdin: "not json at all" })).stdout)).toEqual({ permission: "allow" });
});

// Cursor hands its search and listing over with the folder as `file_path`, and leaves it out for the folder it runs in; its
// glob runs as a search whose pattern is no glob (@cursor/sdk 1.x, its hooked executors' createToolInput).
test("a role's folders hold on Cursor's search and listing as on its reads", async () => {
    const { hooks, ask } = await startHooks();
    const scope = { cwd: "/w", fence: ["notes"], sandbox: true };
    const terminal = { session: "agent-0a1b2c3d", sessionId: "0a1b2c3d-1111", envKeys: [] };
    const retire = hooks.register(hookedTurn({ scope: { ...scope, start: "/w/notes" }, terminal }));
    const search = (tool_name: string, tool_input: object) => ask("pre-tool", { ...MINE, tool_name, tool_input });
    const outside = refusedOnAccountOf("This role works inside notes");
    expect(await search("Grep", { pattern: "/w/finance" })).toEqual({});
    expect(await search("List", { file_path: "drafts" })).toEqual({});
    expect(await search("Grep", { pattern: "x", file_path: "../finance" })).toEqual(outside);
    expect(await search("List", { file_path: "/w/finance" })).toEqual(outside);
    expect(await ask("read", { ...MINE, file_path: "../finance/pay.md", content: "x" })).toMatchObject({ permission: "deny" });
    expect(await search("Grep", { pattern: "x", file_path: "/history/worktrees" })).toEqual(outside);
    expect(await search("Grep", { pattern: "x", file_path: "/history/logs/raw-output/agent-0a1b2c3d-%1.log" })).toEqual({});
    expect(await search("Grep", { pattern: "x", file_path: "/history/logs/raw-output/agent-99999999-%1.log" })).toEqual(outside);
    retire();
    hooks.register(hookedTurn({ scope }));
    expect(await search("Grep", { pattern: "x" })).toEqual(outside);
    // A tool the role withholds is still refused under any name Cursor's executor stands for.
    hooks.register(hookedTurn({ deniedTools: ["Glob"] }));
    expect(await search("Grep", { pattern: "x" })).toEqual(refusedOnAccountOf("Glob is not available to the role"));
});

describe("a turn held to a tool list", () => {
    const LIST = ["Read", "Bash(git log:*)", "mcp__browser"];

    test("a built-in off the list is refused, the shell by its narrowing in preToolUse and again at the gate", async () => {
        const { hooks, ask, wrapped } = await startHooks();
        hooks.register(hookedTurn({ allowedTools: LIST }));
        expect(await ask("pre-tool", { ...MINE, tool_name: "Read", tool_input: { file_path: "/x" } })).toEqual({});
        expect(await ask("pre-tool", { ...MINE, tool_name: "Write", tool_input: { file_path: "/x", content: "y" } })).toEqual(refusedOnAccountOf("not on this turn's tool list"));
        expect(unshieldedCommand((await wrapped("git log --oneline")).command)).toBe("git log --oneline");
        expect(await ask("pre-tool", { ...MINE, tool_name: "Shell", tool_input: { command: "rm -rf build" } })).toMatchObject({ permission: "deny" });
        // A command whose preToolUse never ran reaches the gate bare, and is held to the list there.
        expect(await ask("gate", { ...MINE, command: "rm -rf build" })).toMatchObject({ permission: "deny" });
        expect(await ask("gate", { ...MINE, command: "git log" })).toEqual({ permission: "allow" });
    });

    test("an MCP call is checked by the server beforeMCPExecution names, and one naming nothing is refused", async () => {
        const { hooks, ask } = await startHooks();
        hooks.register(hookedTurn({ allowedTools: LIST }));
        expect(await ask("mcp", { ...MINE, mcp_server_name: "browser", tool_name: "click" })).toEqual({ permission: "allow" });
        expect(await ask("mcp", { ...MINE, mcp_server_name: "crm", tool_name: "list" })).toMatchObject({ permission: "deny" });
        // The daemon's own tools by the names the Claude Code loop gives them.
        expect(await ask("mcp", { ...MINE, mcp_server_name: "custom-user-tools", tool_name: "ask" })).toMatchObject({ permission: "deny" });
        expect(await ask("mcp", { ...MINE, tool_name: "click" })).toMatchObject({ permission: "deny" });
    });
});

describe("a turn's stored secrets", () => {
    const VALUE = "sk-test-0123456789abcdef";
    const secrets = (refusal?: string) => {
        const released: string[][] = [];
        const access: SecretAccess = {
            list: async () => [{ name: "API_TOKEN", value: VALUE, source: "sandbox" }],
            used: () => {},
            release: async (names) => {
                released.push([...names]);
                return refusal === undefined ? { ok: true } : { refusal };
            },
        };
        return { released, secrets: cursorSecrets(access) };
    };

    test("a reference resolves once the gate lets the command run, and what it prints comes back as the reference", async () => {
        const { hooks, ask, wrapped } = await startHooks();
        const stored = secrets();
        hooks.register(hookedTurn({ secrets: stored.secrets }));
        const { command } = await wrapped("printf '%s\\n' {{secret:API_TOKEN}}; printf %s {{secret:API_TOKEN}} | wc -c");
        // What Cursor records, and what the rules read: the reference, never the value.
        expect(command).not.toContain(VALUE);
        expect(stored.released).toEqual([]);
        expect(await ask("gate", { ...MINE, command })).toEqual({ permission: "allow" });
        expect(stored.released).toEqual([["API_TOKEN"]]);
        const run = await shell(command);
        expect(run.stdout.split("\n").map((line) => line.trim())).toEqual(["{{secret:API_TOKEN}}", String(VALUE.length), ""]);
        expect(run.code).toBe(0);
        // One the gate never let through runs with its reference as text.
        expect((await shell((await wrapped("printf %s {{secret:API_TOKEN}} | wc -c")).command)).stdout.trim()).toBe(String("{{secret:API_TOKEN}}".length));
        expect(stored.released).toHaveLength(1);
    });

    test("a release someone declined refuses the command with their reason", async () => {
        const { hooks, ask, wrapped } = await startHooks();
        hooks.register(hookedTurn({ secrets: secrets("The owner declined to release API_TOKEN.").secrets }));
        const { command } = await wrapped("curl -H 'x: {{secret:API_TOKEN}}' https://example.test");
        expect(await ask("gate", { ...MINE, command })).toEqual(denied("The owner declined to release API_TOKEN."));
    });

    test("a file holding a value prints masked in the shell, and may be neither opened by the read tool nor written whole", async () => {
        const { hooks, dir, ask, wrapped } = await startHooks();
        hooks.register(hookedTurn({ secrets: secrets().secrets }));
        const file = join(dir, "config.env");
        writeFileSync(file, `API_TOKEN=${VALUE}\n`);
        expect((await shell((await wrapped(`cat ${file}`)).command)).stdout).toBe("API_TOKEN={{secret:API_TOKEN}}\n");
        expect(await ask("read", { ...MINE, file_path: file, content: `API_TOKEN=${VALUE}` })).toMatchObject({
            permission: "deny",
            user_message: expect.stringContaining("Read it with the shell"),
        });
        expect(await ask("read", { ...MINE, file_path: `${WORKSPACE_ROOT}/README.md`, content: "plain" })).toEqual({ permission: "allow" });
        expect(await ask("pre-tool", { ...MINE, tool_name: "Write", tool_input: { file_path: file, content: "x" } })).toEqual(refusedOnAccountOf("Change it with the shell"));
    });
});

describe("a turn sent in default mode", () => {
    // A person who answers every card the same way, and the cards they were shown.
    const person = (answer: boolean) => {
        const asked: CallAsk[] = [];
        const owner: CursorOwner = {
            approve: async (ask) => {
                asked.push(ask);
                return answer ? { allow: true, always: false } : { allow: false, reason: "Not that one." };
            },
        };
        return { asked, owner };
    };

    test("an edit and an MCP server's tool are put to the person; a read, and the daemon's own tools, are not", async () => {
        const { hooks, ask } = await startHooks();
        const { asked, owner } = person(false);
        hooks.register(hookedTurn({ owner }));
        expect(await ask("pre-tool", { ...MINE, tool_name: "Read", tool_input: { file_path: "/x" } })).toEqual({});
        expect(await ask("pre-tool", { ...MINE, tool_name: "Write", tool_input: { file_path: "/x/a.ts", content: "" } })).toEqual(denied("Not that one."));
        expect(await ask("mcp", { ...MINE, mcp_server_name: "crm", tool_name: "delete" })).toEqual(denied("Not that one."));
        // Their handlers ask instead (cursor-tools.ts).
        expect(await ask("mcp", { ...MINE, mcp_server_name: "custom-user-tools", tool_name: "spawn" })).toEqual({ permission: "allow" });
        expect(asked.map((call) => [call.toolName, call.path])).toEqual([
            ["Write", "/x/a.ts"],
            ["mcp__crm__delete", undefined],
        ]);
    });

    test("a command is put to the person after the rules, unless the rules already asked them", async () => {
        const { hooks, ask, wrapped } = await startHooks();
        const { asked, owner } = person(true);
        const pushed: AgentEvent[] = [];
        const card: AgentEvent = { kind: "permission", requestId: "rule-card", toolName: "Shell", displayName: "Run command", reason: "rule" };
        const gate: CommandGuard = {
            enforcing: true,
            async *consult(command) {
                if (command === "make deploy") {
                    yield card;
                }
                return { allow: true };
            },
        };
        hooks.register(hookedTurn({ gate, owner, push: (event) => pushed.push(event) }));
        for (const command of ["make build", "make deploy"]) {
            expect(await ask("gate", { ...MINE, command: (await wrapped(command)).command })).toEqual({ permission: "allow" });
        }
        expect(asked.map((call) => call.program?.text)).toEqual(["make build"]);
        expect(pushed).toEqual([card]);
    });
});

test("a turn's terminal is handed each command as a tmux-run line by file, and the panel is told of the session once", async () => {
    const { hooks, dir, wrapped } = await startHooks();
    const pushed: AgentEvent[] = [];
    hooks.register(hookedTurn({ push: (event) => pushed.push(event), terminal: { session: "agent-abc", sessionId: "abc", envKeys: ["GH_TOKEN"] } }));
    // Asked of the daemon's socket straight, as the script's shield mode does, since no tmux runs here.
    const fetched = async (command: string): Promise<string> => {
        const id = /shield '[^']+' ([A-Za-z0-9-]+) /u.exec((await wrapped(command)).command)?.[1];
        return new Promise((settle, fail) => {
            request({ socketPath: join(dir, "command-guard.sock"), path: "/shell-command", method: "POST" }, (response) => {
                // SAFETY: the endpoint answers one JSON object naming the command.
                json(response).then((answer) => settle((answer as { command: string }).command), fail);
            })
                .on("error", fail)
                .end(JSON.stringify({ ...MINE, id }));
        });
    };
    const line = await fetched("npm test");
    expect(line).toMatch(/^\/usr\/local\/bin\/tmux-run -e GH_TOKEN -f '?\S+\/line'? agent-abc$/u);
    const run = join(/-f '?([^' ]+)'? /u.exec(line)?.[1] ?? "", "..");
    expect(readFileSync(join(run, "agent"), "utf8")).toContain("npm test");
    expect(readFileSync(join(run, "said"), "utf8")).toBe("npm test");
    await fetched("npm run lint");
    expect(pushed).toEqual([{ kind: "terminal", session: "agent-abc" }]);
});

test("the read tool may not open a withheld skill's files, wherever Cursor reads skills from", async () => {
    const { hooks, ask } = await startHooks();
    hooks.register(hookedTurn({ deniedSkills: ["linear"] }));
    const read = (path: string) => ask("read", { ...MINE, file_path: `${WORKSPACE_ROOT}/${path}`, content: "x" });
    expect(await read(".agents/skills/linear/SKILL.md")).toMatchObject({ permission: "deny" });
    expect(await read(".claude/skills/linear/notes.md")).toMatchObject({ permission: "deny" });
    expect(await read(".agents/skills/github/SKILL.md")).toEqual({ permission: "allow" });
});

// THE PRIVACY SHIELD'S HOOKS, end to end through the generated script: a stand-in shield that finds a fixed word, so
// what is tested is the wiring (what reaches the shield, what Cursor is answered), not the detectors.
describe("the privacy shield's hooks", () => {
    const SECRET = "SECRET-VALUE";
    const TOKEN = "\u27e6NATIONAL_ID_1\u27e7";
    const standInShield = (calls: string[] = []): CursorHookShield => ({
        read: async ({ path, content, image, document, opaque }) => {
            const kind = image !== undefined ? `image:${image.length}` : document !== undefined ? `document:${document.length}` : opaque === true ? "opaque" : "text";
            calls.push(`${path} ${kind}`);
            return content?.includes(SECRET) === true ? `${path} holds personal data.` : undefined;
        },
        toolCall: async ({ tool, input, existing }) => {
            calls.push(`tool ${tool} ${existing ?? "none"}`);
            if (tool === "Grep") {
                return { refuse: "Grep is off." };
            }
            const text = JSON.stringify(input);
            return { input: text.includes(TOKEN) ? (JSON.parse(text.replaceAll(TOKEN, SECRET)) as Record<string, unknown>) : undefined };
        },
        shellOutput: async (output) => output.replaceAll(SECRET, TOKEN),
        edited: (content) => (content.includes(TOKEN) ? content.replaceAll(TOKEN, SECRET) : undefined),
    });
    const shielded = async (calls?: string[]): Promise<HookRig & { readonly retire: () => void }> => {
        const rig = await startHooks();
        return { ...rig, retire: rig.hooks.register(hookedTurn({ shield: standInShield(calls) })) };
    };

    test("a refused read or tool is denied with the shield's sentence, and a tool's input comes back with its tokens read back", async () => {
        const { ask } = await shielded();
        expect(await ask("read", { ...MINE, file_path: "/work/a.txt", content: `id: ${SECRET}` })).toEqual({ permission: "deny", user_message: "/work/a.txt holds personal data." });
        expect(await ask("read", { ...MINE, file_path: "/work/b.txt", content: "clean" })).toEqual({ permission: "allow" });
        expect(await ask("pre-tool", { ...MINE, tool_name: "Grep", tool_input: { pattern: "x" } })).toEqual(denied("Grep is off."));
        expect(await ask("pre-tool", { ...MINE, tool_name: "Read", tool_input: { file_path: `/work/${TOKEN}.txt` } })).toEqual({
            updated_input: { file_path: `/work/${SECRET}.txt` },
        });
        expect(await ask("pre-tool", { ...MINE, tool_name: "Read", tool_input: { file_path: "/work/a.txt" } })).toEqual({});
    });

    // Cursor's read tool sends a PDF (by extension) and a picture (by its signature, whatever its name) to its model as
    // bytes, and tells the read hook content "". The script hands those bytes over, and marks any other file Cursor read
    // that way (a video) opaque; an empty file goes as it is. A whole-file write carries what it would replace.
    test("what Cursor does not hand the hook is read by the script, where its path means what Cursor meant", async () => {
        const calls: string[] = [];
        const { dir, ask } = await shielded(calls);
        const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
        const files: Record<string, Buffer> = {
            "contract.pdf": Buffer.from("%PDF-1.4"),
            "scan.jfif": png,
            "scan.png": Buffer.from([1, 2, 3, 4]),
            "call.mp4": Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]),
            "empty.txt": Buffer.alloc(0),
        };
        for (const [name, bytes] of Object.entries(files)) {
            writeFileSync(join(dir, name), bytes);
        }
        for (const name of [...Object.keys(files), "gone.bin"]) {
            await ask("read", { ...MINE, file_path: join(dir, name), content: "" });
        }
        expect(calls.splice(0)).toEqual(
            ["contract.pdf document:8", "scan.jfif image:12", "scan.png image:4", "call.mp4 opaque", "empty.txt text", "gone.bin opaque"].map((call) => join(dir, call)),
        );
        writeFileSync(join(dir, "notes.txt"), "old text");
        for (const name of ["notes.txt", "fresh.txt"]) {
            await ask("pre-tool", { ...MINE, tool_name: "Write", tool_input: { file_path: join(dir, name), content: "new" } });
        }
        expect(calls).toEqual(["tool Write old text", "tool Write none"]);
    });

    // Cursor writes the wrapper into the call's own arguments and sends it back to its servers with the shell's result
    // (@cursor/sdk executeWithPolicy: `command: t.command`), so the wrapper holds no real value, not even encoded: the
    // script fetches the command with its values from the daemon, once, by an id.
    test("a shell command runs through the script with its values, once, its output masked, its exit code its own", async () => {
        const { dir, wrapped } = await shielded();
        const asked = `echo "id ${TOKEN}"; echo oops >&2; exit 3`;
        const { command, cwd } = await wrapped(asked, dir);
        expect(cwd).toBe(dir);
        const decoded = [...command.matchAll(/[A-Za-z0-9+/=]{16,}/gu)].map((match) => Buffer.from(match[0], "base64").toString("utf8")).join(" ");
        expect(`${command} ${decoded}`).not.toContain(SECRET);
        // What shows the call reads the command as the model wrote it.
        expect(unshieldedCommand(command)).toBe(asked);
        expect(await shell(command)).toEqual({ stdout: `id ${TOKEN}\noops\n`, code: 3 });
        expect(await shell(command)).toEqual({ stdout: expect.stringContaining("no longer holds this command"), code: 1 });
    });

    test("the command gate judges the command that will run, with its values, not the wrapper", async () => {
        const { hooks, ask, wrapped } = await startHooks();
        const asked: { command: string; cwd: string | undefined }[] = [];
        hooks.register(hookedTurn({ gate: gateSaying({ allow: true }, asked), shield: standInShield() }));
        await ask("gate", { ...MINE, command: (await wrapped(`rm -rf build/${TOKEN}`)).command });
        expect(asked.map(({ command }) => command)).toEqual([`rm -rf build/${SECRET}`]);
    });

    test("a working directory whose token was read back stays out of Cursor's arguments, and the command runs in it", async () => {
        const { dir, wrapped } = await shielded();
        const real = mkdtempSync(join(dir, `${SECRET}-`));
        const input = await wrapped("pwd", real.replace(SECRET, TOKEN));
        expect(JSON.stringify(input)).not.toContain(SECRET);
        expect((await shell(input.command, input.cwd)).stdout).toBe(`${real.replace(SECRET, TOKEN)}\n`);
    });

    test("a command that outlives its turn is not run, and one the daemon can't hand over is not run either", async () => {
        const { hooks, wrapped, retire } = await shielded();
        const { command } = await wrapped(`echo ${TOKEN}`);
        retire();
        expect(await shell(command)).toEqual({ stdout: expect.stringContaining("no longer holds this command"), code: 1 });
        await hooks.close();
        expect(await shell(command)).toEqual({ stdout: expect.stringContaining("could not be reached"), code: 1 });
    });

    test("an edit whose new lines carry tokens is written back with their values, and nothing is answered", async () => {
        const { dir, script } = await shielded();
        const file = join(dir, "client.md");
        const edited = async (text: string) => {
            writeFileSync(file, `${text}\n`);
            const { stdout } = await ran("node", [script, "edited"], { stdin: JSON.stringify({ ...MINE, file_path: file, edits: [{ old_string: "", new_string: text }] }) });
            return [stdout, readFileSync(file, "utf8")];
        };
        expect(await edited(`Client: ${TOKEN}`)).toEqual(["", `Client: ${SECRET}\n`]);
        expect(await edited("plain")).toEqual(["", "plain\n"]);
    });

    // A line too long to wait for (minified JSON, a CSV with no newlines) is cut before its end; a value the pipe's read
    // split must still be masked whole, so the cut falls in a gap well before where the read ended.
    describe("over the real shield, a long output line, cut while the command runs", () => {
        const NUMBER = pesel(1985, 3, 14, 4562);
        // What a turn the real shield masks reads of a program printing one long line.
        const printed = async (program: string): Promise<string> => {
            const { hooks, dir, wrapped } = await startHooks();
            const privacy = await privacySliceFake({ policy: { mode: "on" } }).privacyShield.forTurn("cursor", "native", "c-1");
            if (privacy === undefined) {
                throw new Error("no shield");
            }
            hooks.register(hookedTurn({ shield: cursorHookShield(privacy) }));
            const script = join(dir, "long-line.cjs");
            writeFileSync(script, program);
            return (await shell((await wrapped(`node ${script}`)).command)).stdout;
        };

        test("masks a value the first 64 KiB read ends inside, with no gap before it to cut at", async () => {
            // The first pipe read ends five digits into the number.
            const pad = 65_536 - 1 - 5;
            const out = await printed(`process.stdout.write("x".repeat(${pad}) + " ${NUMBER} tail\\n");`);
            expect(out.length).toBeGreaterThan(pad);
            expect(out).not.toContain(NUMBER);
            expect(out.endsWith(" tail\n")).toBe(true);
        }, 30_000);

        test("masks every value of a line many cuts long, and loses nothing between the cuts", async () => {
            const row = `{"note":"klient prosi o kontakt","pesel":"${NUMBER}","ok":true},`;
            const out = await printed(`process.stdout.write(${JSON.stringify(row)}.repeat(4000) + "\\n");`);
            expect(out).not.toContain(NUMBER);
            const masked = out.split("},").filter((part) => part !== "\n");
            expect(masked).toHaveLength(4000);
            expect(masked.every((part) => part.includes("NATIONAL_ID"))).toBe(true);
        }, 30_000);
    });
});
