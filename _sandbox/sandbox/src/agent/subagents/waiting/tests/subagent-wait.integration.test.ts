import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { unstubbed } from "@intentic/testing";
import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { fileOverrunCommand, noteJobShell, openBackgroundJob } from "../../../tools/jobs/background-jobs.js";
import type { ChildSpawnAsk, ChildSupervisor } from "../../children.js";
import { openSpawnedChild, settleSpawnedChild } from "../../subagents.js";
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
    expect(await call("send", { child: "kid-1", message: "Carry on.", provider: "claude" })).toMatchObject({ ok: false });
    expect(sent).toEqual([]);
    await call("send", { child: "kid-1", message: "Carry on.", provider: "claude", model: "claude-sonnet-4-6" });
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
    const job = filed(openBackgroundJob({ conversationId: "parent", profile: {}, conversations }, { command: "build", session: "agent-parent", toolUseId: "build-call" }));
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
    const backgrounded = filed(openBackgroundJob(seed, { command: "pnpm dev", session: "agent-s", toolUseId: "tu-bg" }));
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
