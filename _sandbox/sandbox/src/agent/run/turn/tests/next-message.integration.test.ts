import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { AskNextMessage, NextMessageStart } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { ORPCError } from "@orpc/server";
import type { Services } from "../../../../composition.js";
import type { ConversationState } from "../../../../conversations/actor/conversation-state.js";
import { idleConversation } from "../../../../conversations/actor/conversation-state.js";
import type { PersistedAgent } from "../../../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../../../conversations/registry/agents-store.testing.js";
import { opt } from "../../../../opt.js";
import type { RunnerClient } from "../../../../runners/runner-peer.js";
import { nextMessageForParent, nextMessageOffer } from "../next-message.js";

// What the composer says a message will start from must be what the turn then does: the same reading (coldSessionOf).

let store: string;
beforeEach(async () => {
    store = await mkdtemp(join(tmpdir(), "next-message-"));
    await mkdir(join(store, "projects", "project"), { recursive: true });
    const reads = Array.from({ length: 12 }, (_, at) => [
        { type: "assistant", message: { id: `m${at}`, content: [{ type: "tool_use", id: `t${at}`, name: "Read", input: { file_path: `/file${at}` } }] } },
        { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${at}`, content: "file content\n".repeat(200) }] } },
    ]).flat();
    const lines = reads.map((entry, at) => JSON.stringify({ uuid: `u${at}`, parentUuid: at === 0 ? null : `u${at - 1}`, sessionId: "session", ...entry }));
    await writeFile(join(store, "projects", "project", "session.jsonl"), lines.join("\n"));
});
afterEach(() => rm(store, { recursive: true, force: true }));

const HOUR = 3_600_000;
const stateAt = (tokens: number, cachedAt: number, over: Partial<ConversationState> = {}): ConversationState => {
    const idle = idleConversation();
    return { ...idle, turn: { ...idle.turn, contextTokens: tokens, contextWindow: 1_000_000, promptCache: { at: cachedAt, ttlMs: HOUR } }, ...over };
};
const services = (state: ConversationState | undefined, entry: Partial<PersistedAgent> = {}, over: Partial<Services> = {}) =>
    unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationEntry({ sessionId: "session", ...entry }) }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { sessionStore: async () => store }),
        conversations: unstubbed<Services["conversations"]>("conversations", { state: () => state, sessionIdOf: () => "session" }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { read: async () => [{ role: "user", text: "fix the thing" }] }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse({ modelSetups: [], roleSetups: {} }),
        }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
        ...over,
    });
const offer = (state: ConversationState | undefined, entry: Partial<PersistedAgent> = {}) => nextMessageOffer(services(state, entry), "c1");

test("a large chat gone cold is trimmed by itself, beside its size whole and that of a fresh session", async () => {
    const offered = await offer(stateAt(240_000, Date.now() - 2 * HOUR));
    expect(offered).toMatchObject({ suggested: "trim", basis: "size", carry: { tokens: 240_000 }, trim: { cleared: 2 } });
    expect(offered!.trim!.tokens).toBeLessThan(240_000);
    expect(offered!.summary!.tokens).toBeLessThan(offered!.trim!.tokens);
});

test("a warm one goes on whole, with the fresh session beside it", async () => {
    const offered = await offer(stateAt(240_000, Date.now()));
    expect(offered).toMatchObject({ suggested: "carry", carry: { tokens: 240_000 }, summary: { tokens: expect.any(Number) } });
    expect(offered).not.toHaveProperty("trim");
    // No model is set to write one here, so the fresh session would open on the latest messages alone.
    expect(offered!.summary).not.toHaveProperty("reads");
});

test.each<[string, ConversationState | undefined, Partial<PersistedAgent>]>([
    ["a small chat", stateAt(60_000, 0), {}],
    ["a home, which starts fresh by its own rules", stateAt(240_000, 0), { identity: { home: true } }],
    ["a chat a turn is running in", stateAt(240_000, 0, { phase: { kind: "running" } as ConversationState["phase"] }), {}],
])("%s has nothing to choose", async (_, state, entry) => {
    expect(await offer(state, entry)).toBeUndefined();
});

// The runner trims it, on the account and model this sandbox sends, so the runner is asked and answers by the same reading.
const PLACED: Partial<PersistedAgent> = {
    placement: { kind: "worktree", branch: "agent/c1", repos: [], runner: "omen" },
    profile: { provider: "claude", harness: "native", account: "b", model: "opus" },
};
const asked = async (state: ConversationState, there: ConversationState, entryThere: Partial<PersistedAgent> = {}) => {
    const asks: AskNextMessage[] = [];
    const nextMessage = async (ask: AskNextMessage): Promise<NextMessageStart> => {
        asks.push(ask);
        return opt("offer", await nextMessageForParent(services(there, entryThere), ask));
    };
    const runnerHub = unstubbed<Services["runnerHub"]>("runnerHub", { client: () => unstubbed<RunnerClient>("runner", { nextMessage }) });
    return { offered: await nextMessageOffer(services(state, PLACED, { runnerHub }), "c1"), asks };
};

test("a cold chat on a runner is offered trimmed or whole, as the runner reads it, and no fresh session it could not seed", async () => {
    const cold = stateAt(240_000, Date.now() - 2 * HOUR);
    const { offered, asks } = await asked(cold, cold);
    expect(offered).toEqual({ suggested: "trim", basis: "size", carry: { tokens: 240_000 }, trim: { tokens: expect.any(Number), cleared: 2 } });
    expect(asks).toEqual([{ conversationId: "c1", sessionId: "session", account: "b", model: "opus" }]);
});

test("a chat on a runner is trimmed there once this sandbox moved it to another account, however warm it is", async () => {
    const warm = stateAt(240_000, Date.now());
    const ranOn = { profile: { provider: "claude", harness: "native", account: "a" }, context: { tokens: 240_000, window: 1_000_000, session: "session", account: "a" } } as const;
    expect((await asked(warm, warm, ranOn)).offered).toMatchObject({ suggested: "trim" });
    // Left on the account it ran on, there is one way on, and nothing to choose.
    expect((await asked(warm, warm)).offered).toBeUndefined();
});

test("a small chat on a runner asks nothing of it, and an older or absent runner leaves the message as it was", async () => {
    const cold = stateAt(240_000, Date.now() - 2 * HOUR);
    expect((await asked(stateAt(60_000, 0), cold)).asks).toEqual([]);
    const older = () => unstubbed<RunnerClient>("runner", { nextMessage: () => Promise.reject(new ORPCError("NOT_FOUND")) });
    for (const client of [older, () => undefined]) {
        const runnerHub = unstubbed<Services["runnerHub"]>("runnerHub", { client });
        expect(await nextMessageOffer(services(cold, PLACED, { runnerHub }), "c1")).toBeUndefined();
    }
});
