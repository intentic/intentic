import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { services as routeServices } from "../../harness/route-services.testing.js";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import { contextAs } from "../../app-env.js";
import { personActor } from "../../auth/actor.js";
import type { Services } from "../../composition.js";
import { conversationEntry } from "../registry/agents-store.testing.js";
import { clearHistory, createLongLivedRoutes, startOver } from "./long-lived.routes.js";

// The ways a person empties a long-lived conversation's memory, on the loopback owner's home (no auth configured).

const HOME = homeConversationId("owner@loopback");
const ROWS: TranscriptRow[] = [
    { role: "user", text: "Make the parser faster" },
    { role: "assistant", text: "Done." },
];

// The record and its saved points, in memory: what the presses cut.
const stores = () => {
    const rows: TranscriptRow[] = [];
    const checkpoints = { kept: Number.POSITIVE_INFINITY };
    const plain = routeServices({});
    return {
        checkpoints,
        overrides: {
            transcripts: {
                ...plain.transcripts,
                append: async (_agent: unknown, more: readonly TranscriptRow[]) => void rows.push(...more),
                count: async () => rows.length,
                truncate: async (_agent: unknown, keep: number) => rows.splice(keep).length,
            },
            turnCheckpoints: { ...plain.turnCheckpoints, truncate: async (_id: string, keep: number) => void (checkpoints.kept = keep) },
        },
    };
};

const homeWithHistory = async () => {
    const recorded = stores();
    const deps = routeServices(recorded.overrides);
    const profile = { provider: "claude", harness: "native" } as const;
    await deps.conversations.send(HOME, { kind: "begin", turn: { conversationId: HOME, prompt: "Make the parser faster", isolated: false, profile, home: true } }, 1)
        .settled;
    deps.conversations.send(HOME, { kind: "frame", frame: { kind: "session", sessionId: "session" } }, 2);
    await deps.conversations.send(HOME, { kind: "settle" }, 3).settled;
    await deps.transcripts.append({ id: HOME }, ROWS);
    return { deps, checkpoints: recorded.checkpoints };
};

test.each(["asked", "topic"] as const)("starting over (%s) lets the old session go and marks the next turn, keeping every message", async (why) => {
    const { deps, checkpoints } = await homeWithHistory();
    expect(deps.conversations.sessionIdOf(HOME)).toBe("session");

    expect(await startOver(deps, HOME, why)).toEqual({ ok: true });
    expect(deps.agents.entry(HOME)?.freshPending).toBe(why);
    expect(deps.conversations.sessionIdOf(HOME)).toBeUndefined();
    expect(await deps.transcripts.count({ id: HOME })).toBe(ROWS.length);
    expect(checkpoints.kept).toBe(Number.POSITIVE_INFINITY);
});

test("Delete messages deletes every message and saved point, and marks the next turn fresh", async () => {
    const { deps, checkpoints } = await homeWithHistory();

    expect(await clearHistory(deps, HOME)).toEqual({ dropped: ROWS.length });
    expect(await deps.transcripts.count({ id: HOME })).toBe(0);
    expect(checkpoints.kept).toBe(0);
    expect(deps.agents.entry(HOME)?.freshPending).toBe("cleared");
    expect(deps.conversations.sessionIdOf(HOME)).toBeUndefined();
});

test("refused while the home is working", async () => {
    const deps = routeServices({});
    const profile = { provider: "claude", harness: "native" } as const;
    await deps.conversations.send(HOME, { kind: "begin", turn: { conversationId: HOME, prompt: "go", isolated: false, profile, home: true } }, 1).settled;
    await expect(startOver(deps, HOME, "asked")).rejects.toThrow("working right now");
    await expect(clearHistory(deps, HOME)).rejects.toThrow("working right now");
});

// By id, any long-lived conversation: nobody else's home, whoever may read it, and no ordinary one.
describe("by id", () => {
    const ADA = homeConversationId("ada@example.com");
    const entries = new Map([
        [ADA, conversationEntry({ id: ADA, identity: { home: true, startedBy: "ada@example.com" }, social: { owner: { email: "ada@example.com", since: 1 }, reactions: [] } })],
        ["task", conversationEntry({ id: "task" })],
    ]);
    const press = async (email: string, id: string) => {
        const marked: [string, unknown][] = [];
        const plain = routeServices({});
        const deps = {
            ...plain,
            auth: unstubbed<NonNullable<Services["auth"]>>("auth", {}),
            agents: unstubbed<Services["agents"]>("agents", { entry: (asked) => entries.get(asked), setFreshPending: async (asked, why) => void marked.push([asked, why]) as undefined }),
        };
        const identity = { email, tier: "owner", methods: ["host"] } as const;
        const context = contextAs(personActor(identity), { headers: new Headers(), method: "POST", url: "/agents/x/topic" });
        const answer = await call(createLongLivedRoutes(deps).newTopic, { id }, { context }).catch((error: Error) => error.message);
        return { answer, marked };
    };

    test("starts a new topic in one's own", async () => {
        expect(await press("ada@example.com", ADA)).toEqual({ answer: { ok: true }, marked: [[ADA, "topic"]] });
    });

    test.each([
        ["another person's home", ADA, "not your assistant"],
        ["a conversation opened for a task", "task", "Only a long-lived conversation"],
    ])("refuses %s", async (_, id, why) => {
        const { answer, marked } = await press("bo@example.com", id);
        expect(answer).toContain(why);
        expect(marked).toEqual([]);
    });
});
