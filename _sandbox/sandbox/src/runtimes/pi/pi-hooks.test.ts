import { setImmediate } from "node:timers/promises";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import type { AgentRequest, TurnHooks, TurnPolicy, TurnTools } from "../../agent/providers/agent-request.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { TMUX_RUN_BIN } from "../../terminal/terminal-run.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { NO_TURN } from "../daemon-tools/policy-gate.js";
import { vendorTurnGate } from "../decorators/vendor-gate.js";
import { createPiHooks, UNREADABLE_CALL } from "./pi-hooks.js";

// The daemon's end of the Pi extension's hooks, asked as the extension asks: a JSON payload to an endpoint, the answer
// read back. The loop's half (gate, taint, stream, watchdog) is attached as pi-agent.ts attaches it.

const cards = parkedCards(memoryFleet().conversations);

const VALUE = "sk-live-0123456789abcdef";

const secrets: SecretAccess = {
    list: async () => [{ name: "STRIPE_KEY", value: VALUE, source: "sandbox" }],
    used: () => {},
    release: async () => ({ ok: true }),
};

const request = (
    over: { readonly policy?: TurnPolicy; readonly tools?: TurnTools; readonly hooks?: Partial<TurnHooks> } = {},
): AgentRequest => ({
    execution: unstubbed("execution", {}),
    spec: { prompt: "p", cwd: "/w" },
    policy: over.policy ?? {},
    tools: over.tools ?? {},
    credential: { kind: "container" },
    hooks: { cards, ...over.hooks },
    signal: new AbortController().signal,
});

// Hooks with the loop attached, and the frames the turn's stream received.
const attached = (turnRequest: AgentRequest, options: { readonly tmux?: boolean; readonly sealedAtDoor?: readonly string[] } = {}) => {
    const hooks = createPiHooks(turnRequest, { tmux: options.tmux ?? false, sealedAtDoor: new Set(options.sealedAtDoor ?? []) });
    const { gate, taint } = vendorTurnGate(turnRequest);
    const frames: AgentEvent[] = [];
    hooks.attach({ gate, taint, push: (frame) => frames.push(frame), hold: () => () => {} });
    const ask = async (path: string, payload: unknown) => {
        const endpoint = hooks.endpoints[path];
        if (endpoint === undefined) {
            throw new Error(`no endpoint ${path}`);
        }
        // SAFETY: each payload here is a JSON literal the test wrote, as the extension posts.
        return endpoint.answer(payload as Parameters<typeof endpoint.answer>[0]);
    };
    return { hooks, frames, taint, ask };
};

test("a call before the loop attached is refused, as is one the daemon cannot read", async () => {
    const hooks = createPiHooks(request(), { tmux: false, sealedAtDoor: new Set() });
    expect(await hooks.endpoints["/tool-call"]?.answer({ tool: "bash", input: { command: "ls" } })).toEqual({ block: true, reason: NO_TURN });
    expect(await hooks.endpoints["/tool-call"]?.answer(42)).toEqual({ block: true, reason: UNREADABLE_CALL });
    expect(hooks.endpoints["/tool-call"]?.unreadable).toEqual({ block: true, reason: UNREADABLE_CALL });
});

// Answered sooner, its card would be drawn above the call it is about, which the turn has yet to be told of.
test("a call of a Pi an earlier daemon started waits for the loop, and for the loop to be where that Pi is", async () => {
    const played = Promise.withResolvers<void>();
    // SAFETY: the parts of a held run a hook asks for.
    const held = { takeover: { notes: [] }, pastPlayed: played.promise, note: async () => undefined, written: async () => undefined } as unknown as HeldRun;
    const turn = request({ policy: { allowedTools: ["Read"] } });
    const hooks = createPiHooks(turn, { tmux: false, sealedAtDoor: new Set(), held });
    let answer: unknown;
    void Promise.resolve(hooks.endpoints["/tool-call"]?.answer({ tool: "bash", input: { command: "ls" }, id: "c1" })).then((said) => (answer = said));
    await setImmediate();
    expect(answer).toBeUndefined();
    hooks.attach({ ...vendorTurnGate(turn), push: () => undefined, hold: () => () => undefined });
    await setImmediate();
    expect(answer).toBeUndefined();
    played.resolve();
    await setImmediate();
    expect(answer).toMatchObject({ block: true });
});

test("a call off the turn's tool list is refused under the name the list is written in; a listed one runs as it is", async () => {
    const { ask } = attached(request({ policy: { allowedTools: ["Read", "mcp__ui"] } }));
    const refused = await ask("/tool-call", { tool: "bash", input: { command: "ls" } });
    expect(refused["block"]).toBe(true);
    expect(String(refused["reason"])).toContain("Bash (ls) is not on this turn's tool list");
    expect(String((await ask("/tool-call", { tool: "find", input: { pattern: "*.ts" } }))["reason"])).toContain("Glob");
    expect(await ask("/tool-call", { tool: "read", input: { path: "a.ts" } })).toEqual({});
    expect(await ask("/tool-call", { tool: "mcp__ui__ask", input: { question: "Which?" } })).toEqual({});
});

// 2026-12-29: a role kept to `notes` read any file by a path from where Pi runs, searched everything by naming no path, and
// listed any folder, `ls` being a name no list held.
test("a role's folders hold on every file tool of Pi's, each path as Pi itself reads it", async () => {
    const { hooks, ask } = attached(request({ policy: { roleScope: { cwd: "/w", fence: ["notes"], sandbox: true } } }));
    hooks.session("/s/2026-10-12T10-00-00-000Z_0f1e2d3c-aaaa.jsonl");
    const refusal = async (tool: string, input: object, cwd = "/w/notes"): Promise<string | undefined> => {
        const answer = await ask("/tool-call", { tool, input, cwd });
        return answer["block"] === true ? String(answer["reason"]) : undefined;
    };
    for (const [tool, input] of [
        ["read", { path: "a.md" }],
        ["edit", { path: "drafts/new.md" }],
        ["grep", { pattern: "x" }],
        ["ls", {}],
        ["find", { pattern: "**/*.md" }],
        // What its own terminal printed, kept outside the workspace.
        ["read", { path: "/history/logs/raw-output/agent-0f1e2d3c-%1.log" }],
        // Pi matches an absolute pattern against whole paths.
        ["find", { pattern: "/w/notes/*.md", path: "/w/notes" }],
    ] as const) {
        expect(await refusal(tool, input), `${tool} ${JSON.stringify(input)}`).toBeUndefined();
    }
    for (const [tool, input, cwd] of [
        ["read", { path: "../finance/pay.md" }],
        ["read", { path: "@../finance/pay.md" }],
        ["read", { path: "file:///w/finance/pay.md" }],
        ["read", { path: "/history/worktrees/c2/notes/a.md" }],
        ["read", { path: "/history/logs/raw-output/agent-99999999-%1.log" }],
        ["write", { path: "/w/finance/pay.md" }],
        ["grep", { pattern: "x" }, "/w"],
        ["grep", { pattern: "x", path: "@/w/finance" }],
        ["ls", { path: "/w/finance" }],
        ["ls", {}, "/w"],
        ["find", { pattern: "finance/**" }, "/w"],
        ["find", { pattern: "*.md", path: "@../finance" }],
    ] as const) {
        expect(await refusal(tool, input, cwd), `${tool} ${JSON.stringify(input)}`).toContain("This role works inside notes");
    }
});

test("a shell line's secret reference is resolved before it runs, the rules having read the reference", async () => {
    // The safety judge is asked about the line as written, reference and all; a gate with judging on and no verdict asks.
    const judged: string[] = [];
    const judge: TurnHooks["judge"] = async (program) => {
        judged.push(program);
        return { decision: "allow", sentence: "Sends one request with the key." };
    };
    const { ask } = attached(request({ tools: { secrets }, hooks: { judge } }));
    expect(await ask("/tool-call", { tool: "bash", input: { command: "curl -H {{secret:STRIPE_KEY}} x", timeout: 30 } })).toEqual({
        input: { command: `curl -H ${VALUE} x`, timeout: 30 },
    });
    expect(judged).toEqual(["curl -H {{secret:STRIPE_KEY}} x"]);
    const unknown = await ask("/tool-call", { tool: "bash", input: { command: "echo {{secret:NOPE}}" } });
    expect(unknown["block"]).toBe(true);
});

test("with the panel on, a shell line runs through tmux-run in the session's pane, and the panel is shown once", async () => {
    const { hooks, ask, frames } = attached(request(), { tmux: true });
    hooks.session("/s/2026-10-12T10-00-00-000Z_0f1e2d3c-aaaa.jsonl");
    const first = await ask("/tool-call", { tool: "bash", id: "call-1", input: { command: "npm test" } });
    const second = await ask("/tool-call", { tool: "bash", id: "call-2", input: { command: "npm run build" } });
    // SAFETY: a rewrite answers the input object the shell hook changed.
    const commands = [first, second].map((answer) => (answer["input"] as { command: string }).command);
    expect(commands.every((command) => command.startsWith(TMUX_RUN_BIN) && command.endsWith(" agent-0f1e2d3c"))).toBe(true);
    expect(frames).toEqual([{ kind: "terminal", session: "agent-0f1e2d3c" }]);
});

test("every stored value is masked to its reference in any tool's result, a file read's included", async () => {
    const { ask } = attached(request({ tools: { secrets } }));
    expect(await ask("/tool-result", { tool: "read", input: { path: "notes.md" }, content: [{ type: "text", text: `the key is ${VALUE}` }] })).toEqual({
        content: [{ type: "text", text: "the key is {{secret:STRIPE_KEY}}" }],
    });
    expect(await ask("/tool-result", { tool: "read", input: { path: "a.ts" }, content: [{ type: "text", text: "nothing here" }] })).toEqual({});
});

test("a result the daemon cannot read is withheld rather than shown as it came", async () => {
    const { ask } = attached(request({ tools: { secrets } }));
    const answer = await ask("/tool-result", { tool: "read" });
    expect(JSON.stringify(answer)).toContain("intentic withheld this tool's output");
});

test("outside content is sealed and marks the turn, unless the door already sealed its server", async () => {
    const { ask, taint } = attached(request(), { sealedAtDoor: ["accounts"] });
    const sealed = await ask("/tool-result", { tool: "mcp__web__fetch", input: {}, content: [{ type: "text", text: "a page" }] });
    expect(JSON.stringify(sealed)).toContain("a page");
    expect(sealed).not.toEqual({});
    expect(taint.tainted()).toBe(true);
    expect(await ask("/tool-result", { tool: "mcp__accounts__list", input: {}, content: [{ type: "text", text: "rows" }] })).toEqual({});
});

test("an edit's file goes to the owner's per-edit checks, named as Pi's cwd places it, and what they say rides the result", async () => {
    const reviewed: string[] = [];
    const { ask } = attached(
        request({
            hooks: {
                editReviewers: [
                    async (file, how) => {
                        reviewed.push(file);
                        return `lint found 1 problem in ${file} after ${how}`;
                    },
                ],
            },
        }),
    );
    expect(await ask("/tool-result", { tool: "edit", input: { path: "src/a.ts" }, content: [{ type: "text", text: "Edited" }], cwd: "/w/repo" })).toEqual({
        content: [
            { type: "text", text: "Edited" },
            { type: "text", text: "lint found 1 problem in /w/repo/src/a.ts after this edit" },
        ],
    });
    // A failed edit changed nothing, so nothing is checked.
    expect(await ask("/tool-result", { tool: "write", input: { path: "/w/b.ts" }, content: [{ type: "text", text: "denied" }], isError: true })).toEqual({});
    expect(reviewed).toEqual(["/w/repo/src/a.ts"]);
});

test("each intervention the output repair posts is tallied, and a prompt's frame takes the tally", async () => {
    const hooks = createPiHooks(request(), { tmux: false, sealedAtDoor: new Set() });
    const repair = hooks.endpoints["/repair"];
    expect(hooks.repairs()).toBeUndefined();
    for (const kind of ["toolNameFixed", "toolNameFixed", "emptyNudged", "not-a-kind"]) {
        expect(await repair?.answer({ kind })).toEqual({});
    }
    expect(await repair?.answer(42)).toEqual({});
    expect(hooks.repairs()).toEqual({ toolNameFixed: 2, emptyNudged: 1 });
    expect(hooks.repairs()).toBeUndefined();
});
