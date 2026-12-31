import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { sessionContextOf } from "./limit-handoff.js";

// A spent allowance ends the turn before Claude Code says how large its context is: the last call on file does.
describe("the size of a session whose turn a limit stopped", () => {
    let store: string;
    beforeEach(async () => {
        store = await mkdtemp(join(tmpdir(), "limit-size-"));
        await mkdir(join(store, "projects", "project"), { recursive: true });
    });
    afterEach(() => rm(store, { recursive: true, force: true }));
    const sizeOf = (context: { tokens: number; window: number; session: string } | undefined) =>
        sessionContextOf(
            unstubbed<Services>("services", {
                agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationEntry({ sessionId: "session", ...(context === undefined ? {} : { context }) }) }),
                agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { sessionStore: async () => store }),
                logger: unstubbed<Services["logger"]>("logger", { warn: () => undefined }),
            }),
            { turn: { prompt: "go", agent: "claude", conversationId: "stopped" }, sessionId: "session" },
        );

    test("is what its last call read", async () => {
        const lines = [
            { uuid: "u0", parentUuid: null, type: "user", message: { content: "go" } },
            {
                uuid: "u1",
                parentUuid: "u0",
                type: "assistant",
                message: { id: "m1", content: [{ type: "text", text: "On it" }], usage: { input_tokens: 2, cache_read_input_tokens: 239_000, cache_creation_input_tokens: 998, output_tokens: 5 } },
            },
            { uuid: "u2", parentUuid: "u1", type: "assistant", isApiErrorMessage: true, message: { id: "m2", content: [{ type: "text", text: "limit reached" }] } },
        ];
        await writeFile(join(store, "projects", "project", "session.jsonl"), lines.map((entry) => JSON.stringify(entry)).join("\n"));
        expect(await sizeOf({ tokens: 90_000, window: 1_000_000, session: "session" })).toBe(240_000);
    });

    test("falls back to its last settled turn's, for that session alone", async () => {
        expect(await sizeOf({ tokens: 90_000, window: 1_000_000, session: "session" })).toBe(90_000);
        expect(await sizeOf({ tokens: 90_000, window: 1_000_000, session: "an older one" })).toBeUndefined();
        expect(await sizeOf(undefined)).toBeUndefined();
    });
});
