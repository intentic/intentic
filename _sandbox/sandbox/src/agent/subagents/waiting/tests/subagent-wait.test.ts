import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { unstubbed } from "@intentic/testing";
import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { type ChildSpawnAsk, type ChildSupervisor, type OwnLane, spawnedNote } from "../../children.js";
import { subagentWaitServer } from "../subagent-wait.js";
import { AFTER_WORDS } from "../../starting/child-after.js";
import { CHILD_BRIEF_WORDS } from "../../starting/child-preamble.js";
import { openBackgroundJob } from "../../../tools/jobs/background-jobs.js";

// The fields of a JSON-RPC answer these tests read.
interface Reply {
    readonly id?: number;
    readonly result?: { readonly tools?: readonly { readonly name: string }[]; readonly content?: readonly { readonly text: string }[] };
    readonly error?: { readonly message: string };
}

interface Transport {
    start: () => Promise<void>;
    close: () => Promise<void>;
    send: (message: Reply) => Promise<void>;
    onmessage?: (message: unknown) => void;
}

// Drives the server over its public connect(), so tools/list converts every schema through the SDK the way the CLI's
// listing does.
const connect = async (server: McpSdkServerConfigWithInstance): Promise<(method: string, params: object) => Promise<Reply>> => {
    const pending = new Map<number, (reply: Reply) => void>();
    const transport: Transport = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message) => {
            if (message.id !== undefined) {
                pending.get(message.id)?.(message);
            }
        },
    };
    await (server.instance as unknown as { connect: (transport: Transport) => Promise<void> }).connect(transport);
    let next = 0;
    return (method, params) =>
        new Promise((resolve) => {
            next += 1;
            pending.set(next, resolve);
            transport.onmessage?.({ jsonrpc: "2.0", id: next, method, params });
        });
};

const serverWith = (children: ChildSupervisor | undefined, lane?: OwnLane, task?: string): McpSdkServerConfigWithInstance =>
    subagentWaitServer({
        conversationId: "parent",
        conversations: unstubbed<ConversationActors>("conversations", {}),
        signal: new AbortController().signal,
        ...(children === undefined ? {} : { children }),
        lane,
        task,
    });

const toolNames = async (server: McpSdkServerConfigWithInstance): Promise<readonly string[] | string> => {
    const reply = await (await connect(server))("tools/list", {});
    return reply.result?.tools?.map((tool) => tool.name) ?? `tools/list failed: ${reply.error?.message ?? "no result"}`;
};

// One schema the SDK cannot convert fails the whole listing, and the CLI then mounts the server with no tools at all.
test("a delegating turn's server lists wait, keep and stop beside every supervision tool", async () => {
    await expect(toolNames(serverWith(unstubbed<ChildSupervisor>("children", {})))).resolves.toEqual([
        "providers",
        "spawn",
        "delegate",
        "send",
        "cancel",
        "answer",
        "merge",
        "settle",
        "wait",
        "keep",
        "stop",
    ]);
});

test("a turn that may not delegate still lists wait, keep and stop", async () => {
    await expect(toolNames(serverWith(undefined))).resolves.toEqual(["wait", "keep", "stop"]);
});

test("keep answers not ok, with the reason, for an id that names none of the conversation's commands", async () => {
    const call = await connect(
        subagentWaitServer({ conversationId: "parent", conversations: memoryFleet().conversations, signal: new AbortController().signal }),
    );
    const reply = await call("tools/call", { name: "keep", arguments: { target: "b-nobody", reason: "dev server" } });
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toEqual to compare.
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        { ok: false, message: "No background command of this conversation has that ID." },
    ]);
});

test("answer hands the child its picks keyed by each question's text", async () => {
    const answered: { childId: string; answers: Record<string, string[]> }[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        answer: async (childId, answers) => {
            answered.push({ childId, answers });
            return { ok: true, note: "Answered." };
        },
    });
    const call = await connect(serverWith(children));
    const reply = await call("tools/call", {
        name: "answer",
        arguments: {
            child: "kid-1",
            answers: [
                { question: "Which store?", picks: ["Postgres"] },
                { question: "Which regions?", picks: ["eu", "us"] },
            ],
        },
    });
    expect(answered).toEqual([{ childId: "kid-1", answers: { "Which store?": ["Postgres"], "Which regions?": ["eu", "us"] } }]);
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([{ ok: true, note: "Answered." }]);
});

// A provider with no model went out as a plain send, whose "Sent" the parent read as the move having happened.
test("send refuses half a move and sends nothing, and passes a whole one on", async () => {
    const sent: { childId: string; rehome: unknown }[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        send: async (childId, _message, rehome) => {
            sent.push({ childId, rehome });
            return { ok: true, note: "Sent." };
        },
    });
    const call = await connect(serverWith(children));
    const half = await call("tools/call", { name: "send", arguments: { child: "kid-1", message: "Carry on.", provider: "claude" } });
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toMatchObject to compare.
    expect(half.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toMatchObject([
        { ok: false, message: expect.stringContaining("Nothing was sent") },
    ]);
    expect(sent).toEqual([]);
    await call("tools/call", { name: "send", arguments: { child: "kid-1", message: "Carry on.", provider: "claude", model: "claude-sonnet-4-6" } });
    expect(sent).toEqual([{ childId: "kid-1", rehome: { provider: "claude", model: "claude-sonnet-4-6" } }]);
});

// A child its parent gave a result schema: the schema itself is its tool's input, so the listing shows the model the shape
// and a value off it is refused before the door ever sees it.
test("a child given a result schema lists a result tool taking that shape, and a matching value reaches its door", async () => {
    const taken: unknown[] = [];
    const schema = {
        type: "object",
        properties: { verdict: { type: "string", enum: ["real", "false-positive"] } },
        required: ["verdict"],
        additionalProperties: false,
    };
    const call = await connect(
        subagentWaitServer({
            conversationId: "sub-kid",
            conversations: unstubbed<ConversationActors>("conversations", {}),
            signal: new AbortController().signal,
            result: {
                schema,
                take: (value) => {
                    taken.push(value);
                    return { value };
                },
            },
        }),
    );
    const listed = await call("tools/list", {});
    expect(listed.result?.tools?.map((tool) => tool.name)).toEqual(["wait", "result", "keep", "stop"]);
    // SAFETY: tools/list answers each tool with its JSON Schema input; read here only to compare.
    expect((listed.result?.tools?.find((tool) => tool.name === "result") as { inputSchema?: unknown } | undefined)?.inputSchema).toMatchObject({
        properties: {
            value: {
                type: "object",
                properties: { verdict: { type: "string", enum: ["real", "false-positive"] } },
                required: ["verdict"],
                additionalProperties: false,
            },
        },
        required: ["value"],
    });

    const off = await call("tools/call", { name: "result", arguments: { value: { verdict: "maybe" } } });
    expect(off.result?.content?.[0]?.text).toContain("Input validation error");
    expect(taken).toEqual([]);

    const on = await call("tools/call", { name: "result", arguments: { value: { verdict: "real" } } });
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toEqual to compare.
    expect(on.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        { ok: true, note: "Recorded: your parent receives this value with your report." },
    ]);
    expect(taken).toEqual([{ verdict: "real" }]);
});

// 2026-11-24: `delegate` here always routes as the person the conversation works for; a refusal that raised their
// pairing card answers `open` with the need, as every need-raising call does.
test("delegate hands the task on as the person, and answers open while their card asks", async () => {
    const asked: unknown[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        delegate: async (ask) => {
            asked.push(ask);
            return asked.length === 1
                ? { ok: false, message: "A card asks them now.", open: "need-1" }
                : { ok: true, id: "linked-x", note: "Handed to ops." };
        },
    });
    const call = await connect(serverWith(children));
    const first = await call("tools/call", { name: "delegate", arguments: { to: "ops", task: "Check the build." } });
    expect(first.result?.content?.[0]?.text).toBe(JSON.stringify({ ok: false, state: "open", need: "need-1", message: "A card asks them now." }));
    const second = await call("tools/call", { name: "delegate", arguments: { to: "ops", task: "Check the build." } });
    expect(second.result?.content?.[0]?.text).toBe(JSON.stringify({ ok: true, child: "linked-x", note: "Handed to ops." }));
    expect(asked).toEqual([
        { to: "ops", via: "person", task: "Check the build.", description: undefined },
        { to: "ops", via: "person", task: "Check the build.", description: undefined },
    ]);
});

test("spawn passes a result schema on, and refuses one that is no JSON object before spawning anything", async () => {
    const spawned: unknown[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        spawn: async (spec) => {
            spawned.push(spec.result);
            return { ok: true, id: "sub-x" };
        },
    });
    const call = await connect(serverWith(children));
    await call("tools/call", {
        name: "spawn",
        arguments: {
            prompt: "Verify it",
            provider: "claude",
            model: "claude-sonnet-4-6",
            schema: { type: "object", properties: { ok: { type: "boolean" } } },
        },
    });
    expect(spawned).toEqual([{ schema: { type: "object", properties: { ok: { type: "boolean" } } } }]);
    const bad = await call("tools/call", {
        name: "spawn",
        arguments: { prompt: "Verify it", provider: "claude", model: "claude-sonnet-4-6", schema: { type: "object", default: Number.NaN } },
    });
    // NaN is no JSON value: the schema is refused whole rather than half-read.
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toEqual to compare.
    expect(bad.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        { ok: false, message: "The result schema must be a JSON object: a JSON Schema describing the value you want back." },
    ]);
    expect(spawned).toHaveLength(1);
});

// What the sandbox already gives every child (child-preamble.ts) is said where the parent writes its prompt, and a
// spawn's `after` reaches the engine as named (child-after.ts).
test("spawn says what every child is given already, and passes the siblings named in after on", async () => {
    const asked: unknown[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        spawn: async (spec) => {
            asked.push(spec.after);
            return { ok: true, id: "sub-y", held: true, note: "Waiting after `sub-x`." };
        },
    });
    const call = await connect(serverWith(children));
    const listed = await call("tools/list", {});
    // SAFETY: tools/list answers each tool's description and JSON Schema; only those two fields are read.
    const spawn = (
        listed.result?.tools as
            readonly { name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } }[] | undefined
    )?.find((tool) => tool.name === "spawn");
    expect(spawn?.description).toContain(CHILD_BRIEF_WORDS);
    expect(spawn?.inputSchema.properties["after"]?.description).toBe(AFTER_WORDS);

    await call("tools/call", {
        name: "spawn",
        arguments: { prompt: "Build on it", provider: "claude", model: "claude-sonnet-4-6", after: ["sub-x"] },
    });
    await call("tools/call", { name: "spawn", arguments: { prompt: "Start now", provider: "claude", model: "claude-sonnet-4-6" } });
    expect(asked).toEqual([["sub-x"], undefined]);
});

// A fan-out went out one spawn call per round trip, about 9 s apart (2026-11-30): `more` starts the rest in the same call,
// all at once, each on the call's fields with its own over them, and the answer still reports every child.
test("one spawn with more starts every child at once and reports each, one refused not undoing the rest", async () => {
    const asked: ChildSpawnAsk[] = [];
    let running = 0;
    let most = 0;
    const children = unstubbed<ChildSupervisor>("children", {
        spawn: async (spec) => {
            asked.push(spec);
            const id = `sub-${asked.length}`;
            running += 1;
            most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 5));
            running -= 1;
            return spec.prompt === "Port the CLI" ? { ok: false, message: "No such model." } : { ok: true, id };
        },
    });
    const call = await connect(serverWith(children));
    const reply = await call("tools/call", {
        name: "spawn",
        arguments: {
            prompt: "Port the API",
            provider: "claude",
            model: "claude-opus-5-5",
            effort: "high",
            after: ["sub-base"],
            retryOf: "sub-failed",
            more: [
                { prompt: "Port the UI", paths: ["ui"] },
                { prompt: "Port the CLI", provider: "codex", model: "gpt-6" },
            ],
        },
    });

    expect(most).toBe(3);
    expect(asked.map((spec) => [spec.prompt, spec.provider, spec.model, spec.effort, spec.after, spec.retryOf, spec.paths])).toEqual([
        ["Port the API", "claude", "claude-opus-5-5", "high", ["sub-base"], "sub-failed", undefined],
        // A retry names one child: the rest share every other field, not that one.
        ["Port the UI", "claude", "claude-opus-5-5", "high", ["sub-base"], undefined, ["ui"]],
        ["Port the CLI", "codex", "gpt-6", "high", ["sub-base"], undefined, undefined],
    ]);
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toEqual to compare.
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        {
            ok: true,
            children: [
                { ok: true, child: "sub-1", note: spawnedNote("sub-1") },
                { ok: true, child: "sub-2", note: spawnedNote("sub-2") },
                { ok: false, message: "No such model." },
            ],
        },
    ]);
});

// A lead told only to "name your own" guessed `anthropic` for `claude` and lost its first fan-out (2026-12-01): the words
// name this turn's own ids, and a spawn naming neither goes to the engine without them, which runs it on that lane.
test("spawn's words name the turn's own provider and model, and a spawn naming neither leaves both to the engine", async () => {
    const asked: ChildSpawnAsk[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        spawn: async (spec) => {
            asked.push(spec);
            return { ok: true, id: `sub-${asked.length}` };
        },
    });
    const descriptionOf = async (lane?: OwnLane): Promise<string | undefined> => {
        const listed = await (await connect(serverWith(children, lane)))("tools/list", {});
        // SAFETY: tools/list answers each tool's name and description; only those two fields are read.
        return (listed.result?.tools as readonly { name: string; description: string }[] | undefined)?.find((tool) => tool.name === "spawn")
            ?.description;
    };
    expect(await descriptionOf({ provider: "claude", model: "claude-opus-5-5" })).toContain("are your own, `claude` and `claude-opus-5-5`");
    expect(await descriptionOf({ provider: "claude", model: "claude-opus-5-5" })).not.toContain("thinks as hard as you");
    expect(await descriptionOf({ provider: "claude", model: "claude-opus-5-5", effort: "high" })).toContain("a child thinks as hard as you, `high`");
    expect(await descriptionOf({ provider: "claude" })).toContain("`provider` is your own, `claude`; `model` is required");
    expect(await descriptionOf()).toContain("`provider` and `model` are required");

    const call = await connect(serverWith(children, { provider: "claude", model: "claude-opus-5-5" }));
    await call("tools/call", {
        name: "spawn",
        arguments: { prompt: "Port the API", more: [{ prompt: "Port the CLI", provider: "codex", model: "gpt-6" }] },
    });
    expect(asked).toEqual([{ prompt: "Port the API" }, { prompt: "Port the CLI", provider: "codex", model: "gpt-6" }]);
});

const recordingSpawns = () => {
    const asked: ChildSpawnAsk[] = [];
    const children = unstubbed<ChildSupervisor>("children", {
        spawn: async (spec) => {
            asked.push(spec);
            return { ok: true, id: `sub-${asked.length}` };
        },
    });
    return { asked, children };
};

/* A lead wrote `"paths": null` into each `more` child and the input check refused its whole four-child call, which it
   then wrote out again (2026-12-08, ADEMark C1): null in an optional field is that field left out. */
test("a spawn whose optional fields are null starts its children as if they were left out", async () => {
    const { asked, children } = recordingSpawns();
    const call = await connect(serverWith(children, { provider: "claude", model: "claude-opus-5-5" }));
    const reply = await call("tools/call", {
        name: "spawn",
        arguments: {
            prompt: "W1",
            description: "rate limit",
            paths: null,
            effort: null,
            more: [{ prompt: "W2", description: "dates", paths: null, model: null }],
        },
    });
    expect(reply.error).toBeUndefined();
    expect(asked).toEqual([
        { prompt: "W1", description: "rate limit" },
        { prompt: "W2", description: "dates" },
    ]);
});

/* A lead copied the person's four items out again as its briefs, about 30 s of output before any child started
   (2026-12-08, ADEMark C1): `quoteTask` appends the turn's own words to each child's prompt instead. */
test("quoteTask hands every child the words that started the turn, under its own prompt", async () => {
    const { asked, children } = recordingSpawns();
    const task = "Ship W1 and W2.\nW1. Rate limiting: a token bucket per key.\nW2. Timezone drift in src/dates.ts.";
    const call = await connect(serverWith(children, { provider: "claude", model: "claude-opus-5-5" }, task));
    await call("tools/call", { name: "spawn", arguments: { prompt: "Do W1.", quoteTask: true, more: [{ prompt: "Do W2." }] } });
    expect(asked.map((spec) => spec.prompt)).toEqual([expect.stringMatching(/^Do W1\.\n\n---\n/), expect.stringMatching(/^Do W2\.\n\n---\n/)]);
    for (const spec of asked) {
        expect(spec.prompt).toContain("Your part of it is only what the lines above name");
        expect(spec.prompt.endsWith(task)).toBe(true);
    }
    // Asked for no quote, a prompt goes as written.
    await call("tools/call", { name: "spawn", arguments: { prompt: "Do W3.", quoteTask: false } });
    expect(asked.at(-1)?.prompt).toBe("Do W3.");
});

test("quoteTask on a turn with no words of its own starts nothing and says to write the task out", async () => {
    const { asked, children } = recordingSpawns();
    const call = await connect(serverWith(children, { provider: "claude", model: "claude-opus-5-5" }));
    const reply = await call("tools/call", { name: "spawn", arguments: { prompt: "Do W1.", quoteTask: true } });
    expect(asked).toEqual([]);
    expect(reply.result?.content?.[0]?.text).toContain("Write each child's task into its prompt");
});

// The single-child form answers exactly as it did before `more`.
test("a spawn without more answers its one child as it always did", async () => {
    const children = unstubbed<ChildSupervisor>("children", { spawn: async () => ({ ok: true, id: "sub-one" }) });
    const call = await connect(serverWith(children));
    const reply = await call("tools/call", { name: "spawn", arguments: { prompt: "Port it", provider: "claude", model: "claude-opus-5-5" } });
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toEqual to compare.
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        { ok: true, child: "sub-one", note: spawnedNote("sub-one") },
    ]);
});

// A wait on a name its conversation has no child or command under, answered without the few seconds a child launched a
// moment ago is given to appear (wait-targets.ts): these tests are about what the tool's schema takes, not that grace.
const waitServerOnNothing = (): McpSdkServerConfigWithInstance =>
    subagentWaitServer({ conversationId: "parent", conversations: memoryFleet().conversations, signal: new AbortController().signal, appearMs: 0 });

// `target` was required although the description says `targets` replaces it, so `{targets: [...]}` failed input validation
// before the tool ran (26 failed calls in 25 conversations, 2026-10-16..10-26).
test("wait takes `targets` alone, and says what to name when given neither", async () => {
    const call = await connect(waitServerOnNothing());
    const many = await call("tools/call", { name: "wait", arguments: { targets: ["kid-a", "kid-b"], timeoutSeconds: 5 } });
    expect(many.error).toBeUndefined();
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toMatchObject to compare.
    expect(many.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toMatchObject([{ outcome: "unknown-target" }]);
    const none = await call("tools/call", { name: "wait", arguments: { timeoutSeconds: 5 } });
    // SAFETY: as above, one JSON text block per answer.
    expect(none.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toMatchObject([
        { outcome: "unknown-target", note: expect.stringContaining("`targets`") },
    ]);
});

test("wait accepts a one-second request and clamps it instead of rejecting its schema", async () => {
    const timers = jest.spyOn(globalThis, "setTimeout");
    const call = await connect(waitServerOnNothing());
    const reply = await call("tools/call", { name: "wait", arguments: { target: "missing", timeoutSeconds: 1 } });
    expect(timers.mock.calls.map((args) => args[1])).toContain(5_000);
    timers.mockRestore();
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toEqual([
        {
            outcome: "unknown-target",
            note: "Nothing to wait for: no subagent or background command of this conversation is still running under that id, or its ending was already reported.",
        },
    ]);
});

test("wait accepts a timeout over its ceiling and clamps it instead of rejecting its schema", async () => {
    const timers = jest.spyOn(globalThis, "setTimeout");
    const call = await connect(waitServerOnNothing());
    const reply = await call("tools/call", { name: "wait", arguments: { target: "missing", timeoutSeconds: 3_600 } });
    expect(reply.error).toBeUndefined();
    expect(timers.mock.calls.map((args) => args[1])).toContain(1_800_000);
    timers.mockRestore();
    // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toMatchObject to compare.
    expect(reply.result?.content?.map((block) => JSON.parse(block.text) as unknown)).toMatchObject([{ outcome: "unknown-target" }]);
});

// 2026-11-19, the shinobi-society audit: `tail -f log | grep -m1 "done in|FAILED"` by hand, and waits that timed out on it.
test("wait reads one command's output for `until` as a pattern, and says why it refuses one anywhere else", async () => {
    const conversations = memoryFleet().conversations;
    const job = openBackgroundJob(
        { conversationId: "parent", profile: {}, conversations },
        { command: "pnpm dev", session: "agent-parent", toolUseId: "tu-dev" },
    );
    if (job === undefined) {
        throw new Error("the job dir could not be minted");
    }
    try {
        writeFileSync(join(job.dir, "out"), "vite v6\n  ➜  Local:   http://localhost:5173/\n");
        const call = await connect(subagentWaitServer({ conversationId: "parent", conversations, signal: new AbortController().signal }));
        // SAFETY: the tool answers one JSON text block; `unknown` only narrows JSON.parse's `any` for toMatchObject to compare.
        const said = async (args: object): Promise<unknown> =>
            JSON.parse((await call("tools/call", { name: "wait", arguments: args })).result?.content?.[0]?.text ?? "null") as unknown;
        expect(await said({ target: job.id, until: "(?i)local:\\s+(http\\S+)", timeoutSeconds: 5 })).toMatchObject({
            outcome: "matched",
            match: { line: "  ➜  Local:   http://localhost:5173/", lineNumber: 2 },
        });
        expect(await said({ target: job.id, until: "ready(", timeoutSeconds: 5 })).toMatchObject({
            outcome: "refused",
            note: expect.stringContaining("not a regular expression"),
        });
        expect(await said({ target: "any", until: "ready", timeoutSeconds: 5 })).toMatchObject({
            outcome: "refused",
            note: expect.stringContaining("one background command"),
        });
        expect(await said({ targets: [job.id], until: "ready", timeoutSeconds: 5 })).toMatchObject({ outcome: "refused" });
    } finally {
        rmSync(job.dir, { recursive: true, force: true });
    }
});
