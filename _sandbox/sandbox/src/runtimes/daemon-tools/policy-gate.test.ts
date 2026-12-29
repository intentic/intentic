import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { CONSULT_FAILED } from "../decorators/vendor-ask.js";
import { JS_TOOL_NAME } from "../../seams/js-tool-names.js";
import type { CommandGuard, GuardOutcome, GuardSubject } from "../../guard/command-guard.js";
import { AMBIGUOUS_TURN, consultPolicy, createPolicyGate, NO_GATE, NO_TURN, type PolicyCall, type PolicyTurn, programOf } from "./policy-gate.js";

// One policy answer for every runtime's pre-tool seam: the tool list, the turn's rewrite, then the command gate, and a
// refusal wherever the call cannot be placed or checked.

interface Asked {
    readonly program: string;
    readonly subject: GuardSubject;
    readonly cwd: string | undefined;
}

const gateAnswering = (outcome: GuardOutcome, asked: Asked[] = []): CommandGuard => ({
    enforcing: true,
    async *consult(program, subject, where) {
        asked.push({ program, subject, cwd: where?.cwd });
        yield { kind: "delta", text: "card" };
        return outcome;
    },
});

const turnWith = (gate: CommandGuard | undefined, extra: Partial<PolicyTurn> = {}): PolicyTurn & { readonly pushed: AgentEvent[] } => {
    const pushed: AgentEvent[] = [];
    return { gate, push: (event) => pushed.push(event), pushed, ...extra };
};

test.each<[string, PolicyCall, string | undefined]>([
    ["a shell tool's command", { tool: "Bash", input: { command: "ls" } }, "ls"],
    ["under another runtime's names for the tool and the field", { tool: "exec_command", input: { cmd: "ls -la" } }, "ls -la"],
    ["the program the runtime already knows", { tool: "Shell", input: {}, program: "rm -rf x" }, "rm -rf x"],
    ["the JS backend's script", { tool: JS_TOOL_NAME, input: { code: "console.log(1)" } }, "console.log(1)"],
    ["nothing for an MCP tool, whatever its input names", { tool: "mcp__github__search", input: { input: "rm -rf /" } }, undefined],
    ["nothing for a read, whatever its input names", { tool: "Read", input: { command: "rm -rf /" } }, undefined],
])("what a call runs: %s", (_what, call, program) => {
    expect(programOf(call)?.program).toBe(program);
});

describe("consultPolicy", () => {
    test("no turn is a refusal", async () => {
        expect(await consultPolicy(undefined, { tool: "Read", input: {} })).toEqual({ decision: "deny", reason: NO_TURN });
    });

    test("a program in a turn whose gate is not running is refused; a call that runs nothing is not", async () => {
        expect(await consultPolicy(turnWith(undefined), { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: NO_GATE });
        expect(await consultPolicy(turnWith(undefined), { tool: "Read", input: { file_path: "/work/x" } })).toEqual({ decision: "allow" });
    });

    test("the tool list refuses first, before anything runs or is asked", async () => {
        const asked: Asked[] = [];
        const turn = turnWith(gateAnswering({ allow: true }, asked), { allowedTools: ["Read", "Bash(git log:*)"] });
        expect(await consultPolicy(turn, { tool: "Read", input: {} })).toEqual({ decision: "allow" });
        expect(await consultPolicy(turn, { tool: "Bash", input: { command: "git log --oneline" } })).toEqual({ decision: "allow" });
        const refused = await consultPolicy(turn, { tool: "Bash", input: { command: "rm -rf build" } });
        expect(refused.decision).toBe("deny");
        expect(asked.map((entry) => entry.program)).toEqual(["git log --oneline"]);
    });

    test("a held command parks on the gate with its frames pushed to the turn and its watchdog held, then answers", async () => {
        const asked: Asked[] = [];
        let holds = 0;
        let released = 0;
        const turn = turnWith(gateAnswering({ allow: false, reason: "Deleting files needs your approval." }, asked), {
            hold: () => {
                holds += 1;
                return () => {
                    released += 1;
                };
            },
        });
        expect(await consultPolicy(turn, { tool: "Bash", input: { command: "rm -rf build", workdir: "/work/app" } })).toEqual({
            decision: "deny",
            reason: "Deleting files needs your approval.",
        });
        expect(asked).toEqual([{ program: "rm -rf build", subject: expect.objectContaining({ toolName: "Bash" }), cwd: "/work/app" }]);
        expect(turn.pushed).toEqual([{ kind: "delta", text: "card" }]);
        expect([holds, released]).toEqual([1, 1]);
    });

    // A runtime's hook says where its session is; the call may say it runs elsewhere.
    test("the folder the call names wins over the one the runtime is in", async () => {
        const asked: Asked[] = [];
        const turn = turnWith(gateAnswering({ allow: true }, asked));
        for (const input of [{ command: "npm publish", workdir: "/work/b" }, { command: "npm publish", workdir: "sub" }, { command: "npm publish" }]) {
            await consultPolicy(turn, { tool: "Bash", input, cwd: "/work/a" });
        }
        expect(asked.map((entry) => entry.cwd)).toEqual(["/work/b", "/work/a/sub", "/work/a"]);
    });

    test("a rewrite is judged as the call that will run, and comes back as the new input", async () => {
        const asked: Asked[] = [];
        const turn = turnWith(gateAnswering({ allow: true }, asked), {
            rewrite: async (call) => ({ input: { command: `${String(programOf(call)?.program)} --dry-run` } }),
        });
        expect(await consultPolicy(turn, { tool: "Bash", input: { command: "make deploy" } })).toEqual({
            decision: "rewrite",
            input: { command: "make deploy --dry-run" },
        });
        expect(asked.map((entry) => entry.program)).toEqual(["make deploy --dry-run"]);
        const refusing = turnWith(gateAnswering({ allow: true }), { rewrite: async () => ({ refuse: "not here" }) });
        expect(await consultPolicy(refusing, { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: "not here" });
    });

    test("a gate that enforces nothing is never consulted", async () => {
        const gate: CommandGuard = {
            enforcing: false,
            // eslint-disable-next-line require-yield
            async *consult() {
                throw new Error("an unenforcing gate must never be consulted");
            },
        };
        expect(await consultPolicy(turnWith(gate), { tool: "Bash", input: { command: "rm -rf /" } })).toEqual({ decision: "allow" });
    });

    test("a consult that throws is a refusal, worded by the caller when it asks", async () => {
        const gate: CommandGuard = {
            enforcing: true,
            // eslint-disable-next-line require-yield
            async *consult() {
                throw new Error("the card store is unwritable");
            },
        };
        expect(await consultPolicy(turnWith(gate), { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: CONSULT_FAILED });
        expect(await consultPolicy(turnWith(gate), { tool: "Bash", input: { command: "ls" } }, { failed: () => "own words" })).toEqual({
            decision: "deny",
            reason: "own words",
        });
    });
});

describe("createPolicyGate: placing a call in its turn", () => {
    const deny = (reason: string): CommandGuard => gateAnswering({ allow: false, reason });

    test("an exact key is its turn; with one turn live, any call is that turn's", async () => {
        const gate = createPolicyGate();
        gate.register("a", turnWith(deny("from a")));
        expect(await gate.consult("a", { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: "from a" });
        expect(await gate.consult(undefined, { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: "from a" });
        expect(await gate.consult("stranger", { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: "from a" });
    });

    test("with several turns live, a call naming none of them is refused rather than guessed", async () => {
        const gate = createPolicyGate();
        gate.register("a", turnWith(gateAnswering({ allow: true })));
        gate.register("b", turnWith(gateAnswering({ allow: true })));
        expect(await gate.consult(undefined, { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: AMBIGUOUS_TURN });
        expect(await gate.consult("b", { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "allow" });
    });

    test("with no turn live, a call is refused unless the seam is one outside processes share", async () => {
        expect(await createPolicyGate().consult("a", { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: NO_TURN });
        expect(await createPolicyGate({ noLiveTurn: "allow" }).consult("a", { tool: "Bash", input: { command: "ls" } })).toEqual({
            decision: "allow",
        });
    });

    test("retiring an older registration leaves the turn that replaced it", async () => {
        const gate = createPolicyGate();
        const retireOld = gate.register("a", turnWith(deny("old")));
        gate.register("a", turnWith(deny("new")));
        retireOld();
        expect(await gate.consult("a", { tool: "Bash", input: { command: "ls" } })).toEqual({ decision: "deny", reason: "new" });
    });
});

// 2026-10-25: a role's withheld tools and folders bound only the Claude Code loop; every runtime's gate reads them now.
describe("the role's limits, on every runtime's gate", () => {
    const allowAll = gateAnswering({ allow: true });
    const scope = { cwd: "/w", fence: ["notes"], sandbox: false } as const;

    test("a tool the role withholds is refused in the one vocabulary, a skill entry is never a tool call", async () => {
        const turn = turnWith(allowAll, { deniedTools: ["Edit", "Write", "Bash", "Skill(x)"] });
        expect(await consultPolicy(turn, { tool: "Edit", input: { file_path: "/w/notes/a.md" } })).toMatchObject({ decision: "deny" });
        expect(await consultPolicy(turn, { tool: "Bash", input: { command: "ls" } })).toMatchObject({
            decision: "deny",
            reason: expect.stringContaining("not available to the role"),
        });
        expect(await consultPolicy(turn, { tool: "Read", input: { file_path: "/w/notes/a.md" } })).toEqual({ decision: "allow" });
        expect(await consultPolicy(turn, { tool: "Skill", input: {} })).toEqual({ decision: "allow" });
    });

    test("a file outside the folders, or the sandbox's config, is refused; one inside passes", async () => {
        const turn = turnWith(allowAll, { scope });
        expect(await consultPolicy(turn, { tool: "Read", input: { file_path: "/w/notes/a.md" } })).toEqual({ decision: "allow" });
        expect(await consultPolicy(turn, { tool: "Read", input: { file_path: "/w/src/a.ts" } })).toMatchObject({ decision: "deny", reason: expect.stringContaining("src/a.ts") });
        // A patch names several files; one outside is enough.
        expect(await consultPolicy(turn, { tool: "Edit", input: {}, paths: ["notes/a.md", "src/b.ts"] })).toMatchObject({ decision: "deny" });
        expect(await consultPolicy(turnWith(allowAll, { scope: { cwd: "/w", fence: undefined, sandbox: false } }), { tool: "Write", input: { file_path: "/w/.intentic/config/settings.json" } })).toMatchObject({
            decision: "deny",
            reason: expect.stringContaining("sandbox's own configuration"),
        });
    });

    // 2026-12-29: outside the workspace nothing was judged, another conversation's checkout and transcript included.
    test("what the machine keeps of other conversations is refused, and what this one's terminal printed is not", async () => {
        const turn = turnWith(allowAll, { scope: { ...scope, copies: { history: "/history", auth: "/auth", conversationId: "c1" } } });
        const read = (file_path: string) => consultPolicy(turn, { tool: "Read", input: { file_path }, session: "0a1b2c3d-1111" });
        const refused = { decision: "deny" as const, reason: expect.stringContaining("This role works inside notes") };
        expect(await read("/history/worktrees/c2/notes/a.md")).toEqual(refused);
        expect(await read("/auth/codex/sessions/1.jsonl")).toEqual(refused);
        expect(await read("/history/logs/raw-output/agent-99999999-%1.log")).toEqual(refused);
        expect(await read("/history/logs/raw-output/agent-0a1b2c3d-%1.log")).toEqual({ decision: "allow" });
    });

    // 2026-12-29: every path was read from the workspace's root, while the turn runs in the folder its role starts in, so a
    // patch of a file in the folder was refused and one that climbed out of it was let through.
    test.each<[string, Partial<PolicyCall>, string | undefined]>([
        ["a patch in the folder", { tool: "Edit", input: {}, paths: ["a.md"] }, undefined],
        ["a patch that climbs out", { tool: "Edit", input: {}, paths: ["a.md", "../finance/pay.md"] }, "finance/pay.md"],
        ["a search of the folder", { tool: "Grep", input: { pattern: "x" } }, undefined],
        ["a search with no path in another folder", { tool: "Grep", input: { pattern: "x" }, cwd: "/w/finance" }, "finance"],
        ["a listing of another folder", { tool: "LS", input: { path: "/w/finance" } }, "finance"],
    ])("a path is read from the folder the call runs in, else the one the turn starts in: %s", async (_what, call, refused) => {
        const turn = turnWith(allowAll, { scope: { ...scope, start: "/w/notes" } });
        const said = refused === undefined ? { decision: "allow" as const } : { decision: "deny" as const, reason: expect.stringContaining(refused) };
        expect(await consultPolicy(turn, { tool: "Read", input: {}, ...call })).toEqual(said);
        // The same with the runtime naming the folder itself, as Codex and Pi do.
        expect(await consultPolicy(turnWith(allowAll, { scope }), { tool: "Read", input: {}, cwd: "/w/notes", ...call })).toEqual(said);
    });
});
