import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { fileOverrunCommand, noteJobShell } from "../../../tools/jobs/background-jobs.js";
import { openJobNow } from "../../../tools/jobs/background-jobs.testing.js";
import type { ChildSpawnAsk, ChildSupervisor } from "../../children.js";
import { openSpawnedChild, settleSpawnedChild } from "../../subagents.js";
import { answer, move } from "../moves.js";
import { type SubagentWaitDeps, subagentWaitServer } from "../subagent-wait.js";

// The `subagents` server called as the CLI calls it, over its own connect(), so the SDK checks every argument against the
// tool's schema first. That every tool lists is served-tool-schemas.test.ts's.

type Transport = Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0];
type Reply = { readonly id?: number; readonly result?: { readonly content?: readonly { readonly text: string }[] } };

// A call's answer: its one JSON text block parsed, or its text where the SDK refused the call.
const caller = async (deps: Partial<SubagentWaitDeps>): Promise<(name: string, args: object) => Promise<unknown>> => {
    const server = subagentWaitServer({
        conversationId: "parent",
        conversations: unstubbed<ConversationActors>("conversations", {}),
        signal: new AbortController().signal,
        ...deps,
    });
    const pending = new Map<number, (reply: Reply) => void>();
    const transport: Transport = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message) => {
            // SAFETY: the server answers a tools/call with this shape; every field read is optional.
            const reply = message as Reply;
            pending.get(reply.id ?? 0)?.(reply);
        },
    };
    await server.instance.connect(transport);
    let next = 0;
    return async (name, args) => {
        next += 1;
        const { promise, resolve } = Promise.withResolvers<Reply>();
        pending.set(next, resolve);
        transport.onmessage?.({ jsonrpc: "2.0", id: next, method: "tools/call", params: { name, arguments: args } });
        const text = (await promise).result?.content?.[0]?.text ?? "";
        return text.startsWith("{") ? JSON.parse(text) : text;
    };
};

const spawning = (spawn: (spec: ChildSpawnAsk, nth: number) => ReturnType<ChildSupervisor["spawn"]> = async (_spec, nth) => ({ ok: true, id: `sub-${nth}` })) => {
    const asked: ChildSpawnAsk[] = [];
    return { asked, children: unstubbed<ChildSupervisor>("children", { spawn: (spec) => spawn(spec, asked.push(spec)) }) };
};

// A provider with no model went out as a plain send, whose "Sent" the parent read as the move having happened.
test("send refuses half a move and sends nothing, and passes a whole one on", async () => {
    const sent: unknown[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        send: async (_child, _message, rehome) => {
            sent.push(rehome);
            return { ok: true };
        },
    });
    const call = await caller({ children });
    expect(await call("send", { to: "kid-1", message: "Carry on.", provider: "claude" })).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
    await call("send", { to: "kid-1", message: "Carry on.", provider: "claude", model: "claude-sonnet-4-6" });
    expect(sent).toEqual([{ provider: "claude", model: "claude-sonnet-4-6" }]);
});

test("a child's result is held to its parent's schema before its door sees it", async () => {
    const taken: unknown[] = [];
    const call = await caller({
        result: {
            schema: { type: "object", properties: { verdict: { type: "string", enum: ["real", "false-positive"] } }, required: ["verdict"], additionalProperties: false },
            take: (value) => {
                taken.push(value);
                return { value };
            },
        },
    });
    expect(await call("result", { value: { verdict: "maybe" } })).toContain("Input validation error");
    expect(taken).toEqual([]);
    expect(await call("result", { value: { verdict: "real" } })).toMatchObject({ ok: true });
    expect(taken).toEqual([{ verdict: "real" }]);
});

// A fan-out went out one spawn call per round trip, about 9 s apart (2026-11-30). A lead then wrote `"paths": null` into
// each `more` child and the input check refused its whole call (2026-12-08): null in an optional field is it left out.
test("one spawn with more starts every child at once, null fields as left out, one refused not undoing the rest", async () => {
    const all = Promise.withResolvers<void>();
    const { asked, children } = spawning(async (spec, nth) => {
        if (nth === 3) {
            all.resolve();
        }
        await all.promise;
        return spec.prompt === "Port the CLI" ? { ok: false, message: "No such model." } : { ok: true, id: `sub-${nth}` };
    });
    const call = await caller({ children, lane: { provider: "claude", model: "claude-opus-5-5" } });
    const reply = await call("spawn", {
        prompt: "Port the API",
        effort: "high",
        paths: null,
        after: ["sub-base"],
        retryOf: "sub-failed",
        more: [
            { prompt: "Port the UI", paths: ["ui"], model: null },
            { prompt: "Port the CLI", provider: "codex", model: "gpt-6" },
        ],
    });
    expect(asked).toEqual([
        { prompt: "Port the API", effort: "high", after: ["sub-base"], retryOf: "sub-failed" },
        // A retry names one child: the rest share every other field, not that one.
        { prompt: "Port the UI", effort: "high", after: ["sub-base"], paths: ["ui"] },
        { prompt: "Port the CLI", effort: "high", after: ["sub-base"], provider: "codex", model: "gpt-6" },
    ]);
    expect(reply).toMatchObject({ ok: true, children: [{ child: "sub-1" }, { child: "sub-2" }, { ok: false, message: "No such model." }] });
});

test("a spawn that is `answerOnly` asks for no folders, and a child of `more` makes that choice for itself", async () => {
    const { asked, children } = spawning();
    const call = await caller({ children, lane: { provider: "claude", model: "claude-opus-5-5" } });
    await call("spawn", { prompt: "Sort one.", answerOnly: true, more: [{ prompt: "Sort two." }, { prompt: "Port the UI.", paths: ["ui"] }, { prompt: "Port it all.", answerOnly: false }] });
    expect(asked).toEqual([{ prompt: "Sort one.", paths: [] }, { prompt: "Sort two.", paths: [] }, { prompt: "Port the UI.", paths: ["ui"] }, { prompt: "Port it all." }]);
    asked.length = 0;
    await call("spawn", { prompt: "Port the UI.", paths: ["ui"], more: [{ prompt: "Sort one.", answerOnly: true }] });
    expect(asked).toEqual([{ prompt: "Port the UI.", paths: ["ui"] }, { prompt: "Sort one.", paths: [] }]);
    asked.length = 0;
    expect(await call("spawn", { prompt: "Sort one.", answerOnly: true, paths: ["ui"] })).toMatchObject({ ok: false, message: expect.stringContaining("pass one of them") });
    expect(await call("spawn", { prompt: "Judge it.", answerOnly: true, freshOf: { conversationId: "sub-1", kind: "review" } })).toMatchObject({ ok: false, message: expect.stringContaining("`freshOf`") });
    expect(asked).toEqual([]);
});

/* A lead copied the person's four items out again as its briefs, about 30 s of output before any child started
   (2026-12-08): `quoteTask` appends the turn's own words to each child's prompt instead. */
test("quoteTask hands every child the words that started the turn under its own prompt, and starts nothing where there are none", async () => {
    const { asked, children } = spawning();
    const task = "Ship W1 and W2.\nW1. Rate limiting.\nW2. Timezone drift.";
    const args = { prompt: "Do W1.", provider: "claude", model: "claude-opus-5-5", quoteTask: true };
    expect(await (await caller({ children }))("spawn", args)).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
    await (await caller({ children, task }))("spawn", { ...args, more: [{ prompt: "Do W2." }] });
    expect(asked.map((spec) => [spec.prompt.split("\n")[0], spec.prompt.endsWith(task)])).toEqual([
        ["Do W1.", true],
        ["Do W2.", true],
    ]);
});

// `target` was required although the description says `targets` replaces it, so `{targets: [...]}` failed input validation
// before the tool ran (26 failed calls in 25 conversations, 2026-10-16..10-26).
test("wait takes `targets` alone, and clamps a timeout past either end instead of refusing it", async () => {
    const call = await caller({ conversations: memoryFleet().conversations, appearMs: 0 });
    expect(await call("wait", { targets: ["kid-a", "kid-b"], timeoutSeconds: 5 })).toMatchObject({ outcome: "unknown-target" });
    const timers = jest.spyOn(globalThis, "setTimeout");
    expect(await call("wait", { target: "missing", timeoutSeconds: 1 })).toMatchObject({ outcome: "unknown-target" });
    expect(await call("wait", { target: "missing", timeoutSeconds: 3_600 })).toMatchObject({ outcome: "unknown-target" });
    const armed = timers.mock.calls.map((args) => args[1]);
    timers.mockRestore();
    expect(armed).toEqual(expect.arrayContaining([5_000, 1_800_000]));
});

const filed = <T>(job: T | undefined): T => {
    if (job === undefined) {
        throw new Error("the job was not filed");
    }
    return job;
};

test("wait on both a command and a child returns both endings, and `until` as a pattern takes one command only", async () => {
    const { conversations } = memoryFleet();
    const call = await caller({ conversations });
    const job = filed(openJobNow({ conversationId: "parent", profile: {}, conversations }, { command: "build", session: "agent-parent", toolUseId: "build-call" }));
    try {
        noteJobShell(conversations, "build-call", "bash-build");
        writeFileSync(join(job.dir, "out"), "vite v6\n  Local: http://localhost:5173/\n");
        expect(await call("wait", { target: job.id, until: "(?i)local:\\s+(http\\S+)", timeoutSeconds: 5 })).toMatchObject({ outcome: "matched", match: { lineNumber: 2 } });
        for (const args of [{ target: job.id, until: "ready(" }, { target: "any", until: "ready" }, { targets: [job.id], until: "ready" }]) {
            expect(await call("wait", { ...args, timeoutSeconds: 5 })).toMatchObject({ outcome: "refused" });
        }
        openSpawnedChild({ conversationId: "parent", conversations, subagentsDir: undefined }, { id: "child", description: "fix" });
        const waiting = call("wait", { targets: ["bash-build", "child"], timeoutSeconds: 5 });
        writeFileSync(join(job.dir, "status"), "0\n");
        settleSpawnedChild(conversations, "child", { status: "completed", report: "fixed" });
        expect(await waiting).toMatchObject({ outcome: "finished", agents: [{ id: "child", status: "completed" }], jobs: [{ id: "bash-build", exitCode: 0, running: false }] });
    } finally {
        rmSync(job.dir, { recursive: true, force: true });
    }
});

// TaskStop refuses an id the CLI does not hold before any hook sees it, and a foreground call filed as a job when it ran past
// its time has only the sandbox's: 170 failed stops from 2026-10-02 to 10-26, each leaving its command running. `stop`
// takes that id and the CLI's alike.
test("stop ends a background job by the sandbox's id or by the CLI's, and says which ids it does not know", async () => {
    const { conversations } = memoryFleet();
    const call = await caller({ conversations });
    const seed = { conversationId: "parent", profile: {}, conversations };
    const ran = mkdtempSync(join(tmpdir(), "intentic-run-"));
    // What tmux-run leaves for a foreground command still running: its own files, and no status yet.
    writeFileSync(join(ran, "cmd"), "npx eslint src\n");
    writeFileSync(join(ran, "out"), "Need to install the following packages\n");
    const overran = filed(fileOverrunCommand(seed, { dir: ran, command: "npx eslint src", session: "agent-s", description: undefined, toolUseId: "tu-over", startedAt: Date.now() }));
    const backgrounded = filed(openJobNow(seed, { command: "pnpm dev", session: "agent-s", toolUseId: "tu-bg" }));
    noteJobShell(conversations, "tu-bg", "bdev1");
    const stop = (target: string): Promise<unknown> => call("stop", { target });
    // No pane ran either here, so each end is written down on its runner's behalf, with a SIGTERM's code.
    expect(await stop(overran.id)).toMatchObject({ ok: true, outcome: "stopped", job: { id: overran.id, exitCode: 143, running: false } });
    expect(readFileSync(join(ran, "status"), "utf8").trim()).toBe("143");
    expect(await stop("bdev1")).toMatchObject({ ok: true, outcome: "stopped", job: { id: "bdev1", exitCode: 143 } });
    expect(await stop(overran.id)).toMatchObject({ ok: true, outcome: "ended" });
    expect(await stop("bnobody")).toMatchObject({ ok: false, outcome: "unknown" });
    rmSync(ran, { recursive: true, force: true });
    rmSync(backgrounded.dir, { recursive: true, force: true });
});

// One verb per act since 2026-12-28 (fourteen tools before, `cancel`, `fanout_stop` and `stop` among them): what is named
// says which of the moves underneath runs.
test("stop ends what its target names: a command, a subagent, or a fan-out's run", async () => {
    const { conversations } = memoryFleet();
    const made: unknown[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        cancel: async (child) => {
            made.push({ cancel: child });
            return { ok: true };
        },
    });
    const fanoutStop = move("fanout_stop", { run: z.string() }, ({ run }) => {
        made.push({ fanout_stop: run });
        return answer({ ok: true });
    });
    const call = await caller({ conversations, children, more: [fanoutStop] });
    const job = filed(openJobNow({ conversationId: "parent", profile: {}, conversations }, { command: "pnpm dev", session: "agent-s", toolUseId: "tu-dev" }));
    try {
        expect(await call("stop", { target: job.id })).toMatchObject({ ok: true, outcome: "stopped", job: { id: job.id } });
        expect(made).toEqual([]);
        await call("stop", { target: "sub-1" });
        await call("stop", { target: "all" });
        await call("stop", { target: "wfr-brave-otter" });
        expect(made).toEqual([{ cancel: "sub-1" }, { cancel: "all" }, { fanout_stop: "wfr-brave-otter" }]);
    } finally {
        rmSync(job.dir, { recursive: true, force: true });
    }
});

test("a wait on a fan-out's run is answered in the wait's words, by itself only, and never waits past its ceiling", async () => {
    const asked: unknown[] = [];
    const answers = [
        { run: "wfr-1", state: "done", result: 7, waitOutcome: "ended" },
        { run: "wfr-1", state: "running", waitOutcome: "timeout" },
        { run: "wfr-1", state: "running" },
        { ok: false, message: "No such run." },
    ];
    const status = move("fanout_status", { run: z.string(), waitSeconds: z.number() }, (args) => {
        asked.push(args);
        return answer(answers.shift() ?? {});
    });
    const call = await caller({ conversations: memoryFleet().conversations, more: [status], appearMs: 0 });
    expect(await call("wait", { target: "wfr-1" })).toEqual({ outcome: "finished", run: "wfr-1", state: "done", result: 7 });
    expect(await call("wait", { targets: ["wfr-1"], timeoutSeconds: 9_999 })).toEqual({ outcome: "timeout", run: "wfr-1", state: "running" });
    expect(await call("wait", { target: "wfr-1", timeoutSeconds: 0 })).toEqual({ outcome: "running", run: "wfr-1", state: "running" });
    expect(await call("wait", { target: "wfr-gone" })).toEqual({ outcome: "unknown-target", note: "No such run." });
    expect(await call("wait", { targets: ["wfr-1", "sub-1"] })).toMatchObject({ outcome: "refused" });
    expect(asked).toEqual([
        { run: "wfr-1", waitSeconds: 600 },
        { run: "wfr-1", waitSeconds: 1_800 },
        { run: "wfr-1", waitSeconds: 0 },
        { run: "wfr-gone", waitSeconds: 600 },
    ]);
});

test("a spawn with `to` hands the task to another sandbox, taking nothing that sandbox decides", async () => {
    const handed: unknown[] = [];
    const { asked, children } = spawning();
    const both = unstubbed<ChildSupervisor>("children", {
        spawn: children.spawn,
        delegate: async (ask) => {
            handed.push(ask);
            return handed.length === 1 ? { ok: true, id: "linked-1", note: "Handed over." } : { ok: false, message: "A card asks first.", open: "need-1" };
        },
    });
    const call = await caller({ children: both });
    // Fields a model fills in with null are left out, here as in any spawn.
    expect(await call("spawn", { to: "ops", prompt: "Count incidents.", description: "incidents", model: null })).toEqual({ ok: true, child: "linked-1", note: "Handed over." });
    expect(await call("spawn", { to: "ops", prompt: "Count again." })).toEqual({ ok: false, state: "open", need: "need-1", message: "A card asks first." });
    expect(handed).toMatchObject([{ to: "ops", task: "Count incidents.", description: "incidents" }, { to: "ops", task: "Count again." }]);
    expect(await call("spawn", { to: "ops", prompt: "Count.", provider: "claude", more: [{ prompt: "And that." }] })).toEqual({
        ok: false,
        message: "Nothing was started: with `to`, the other sandbox decides how the task runs, so leave out `provider`, `more`.",
    });
    expect([handed.length, asked.length]).toEqual([2, 0]);
});

test("merge brings held work in, and with alreadyIn only records that it is", async () => {
    const made: string[] = [];
    const taking = (name: string) => async (child: string) => {
        made.push(`${name} ${child}`);
        return { ok: true } as const;
    };
    const children = unstubbed<ChildSupervisor>("children", { merge: taking("merge"), settle: taking("settle") });
    const call = await caller({ children });
    await call("merge", { child: "sub-1" });
    await call("merge", { child: "sub-1", alreadyIn: false });
    await call("merge", { child: "sub-1", alreadyIn: true });
    expect(made).toEqual(["merge sub-1", "merge sub-1", "settle sub-1"]);
});

// Under its status tool's own name a run's result was cut by the MCP output guard, which leaves a wait's answers alone.
test("a fan-out's long result is cut like a report, its whole kept behind a handle, and a short one is the value itself", async () => {
    const logsDir = mkdtempSync(join(tmpdir(), "intentic-run-result-"));
    try {
        const findings = Array.from({ length: 2_000 }, (_, at) => ({ at, verdict: "real" }));
        const results = [{ findings }, { findings: [] }];
        const status = move("fanout_status", { run: z.string(), waitSeconds: z.number() }, ({ run }) => answer({ run, state: "done", result: results.shift(), waitOutcome: "ended" }));
        const call = await caller({ conversations: memoryFleet().conversations, more: [status], logsDir });
        const long = z.object({ outcome: z.literal("finished"), result: z.string() }).parse(await call("wait", { target: "wfr-1" }));
        expect(long.result.length).toBeLessThan(12_000);
        const kept = /full: retrieve-output (\S+)/u.exec(long.result)?.[1] ?? "";
        expect(kept).toStartWith(join(logsDir, "raw-output/mcp-parent-"));
        expect(readFileSync(kept, "utf8").trim()).toBe(JSON.stringify({ findings }));
        expect(await call("wait", { target: "wfr-1" })).toMatchObject({ result: { findings: [] } });
    } finally {
        rmSync(logsDir, { recursive: true, force: true });
    }
});
