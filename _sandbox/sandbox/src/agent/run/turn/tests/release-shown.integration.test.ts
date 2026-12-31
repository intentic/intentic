import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { carryingOn } from "../../../../conversations/actor/conversation-holdings.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { RUNTIME_ADAPTERS } from "../../../../runtimes/runtime-table.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import { transcriptPageOf } from "../../../../sessions/agent-transcript.js";
import { turnDoors } from "../turn-doors.js";

// What windows hear as waiting words go out. The sandbox lets go of them and starts their turn in one breath, and told of
// the two apart every window drew them for a moment as waiting for the agent to be free, in the strip over the composer,
// between "Not sent" and the turn that had them (horse-2mps, 2026-12-29).

const NOW = 1_800_000_000_000;
const PROFILE = { agent: "claude", harness: "native" } as const;
const words = (id: string, prompt: string) =>
    ({ id, voice: "person", queuedAt: NOW, turn: { conversationId: "c1", messageId: id, prompt, ...PROFILE } }) as const;

// A conversation at rest: `held` handed back by a refusal, `later` booked for tomorrow. A turn begins once `begin` is called.
const atRest = async () => {
    const { agents, conversations } = memoryFleet();
    await agents.init();
    const turn = (prompt: string) => ({ conversationId: "c1", isolated: false, prompt, profile: PROFILE });
    await beginTurn(conversations, turn("earlier"), NOW);
    await conversations.send("c1", { kind: "settle" }, NOW).settled;
    await conversations.send("c1", { kind: "queue-returned", items: [words("held", "sent first")] }).settled;
    await conversations.send("c1", { kind: "queue-scheduled", item: words("later", "for later"), booking: { until: NOW + 86_400_000 } }).settled;
    const services = unstubbed<Services>("services", {
        adapters: RUNTIME_ADAPTERS,
        agents,
        conversations,
        events: createDomainEvents(() => {}),
        runnerParent: {},
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/release-shown" }),
        config: unstubbed<Services["config"]>("config", { historyRoot: mkdtempSync(join(tmpdir(), "release-shown-")) }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { page: (_agent, window) => transcriptPageOf([], window) }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
    });
    const prepared = Promise.withResolvers<void>();
    const doors = turnDoors(
        () => services,
        async function* () {
            await prepared.promise;
            await beginTurn(conversations, turn("sent first"), NOW);
            yield { kind: "done" };
        },
    );
    // The card's status with the messages it says wait for nothing in particular, once per change of either.
    const told: string[] = [];
    let opening = true;
    agents.subscribe((all) => {
        const card = all.find((agent) => agent.id === "c1") as AgentSummary;
        const queue = card.queue?.items ?? [];
        const held = card.queue?.paused === "refused" || card.queue?.paused === "stopped";
        const said = `${card.status}: ${queue.map((item) => `${item.id} ${item.until !== undefined ? "booked" : held ? "held" : "free"}`).join(", ")}`;
        if (!opening && told.at(-1) !== said) {
            told.push(said);
        }
        opening = false;
    });
    const begin = async (): Promise<void> => {
        prepared.resolve();
        await waitFor(() => expect(conversations.state("c1")?.phase.kind).toBe("running"));
    };
    return { conversations, doors, told, begin };
};

type Chat = Awaited<ReturnType<typeof atRest>>;

test.each<[string, (chat: Chat) => Promise<unknown>]>([
    [
        "the sandbox lets go by itself",
        ({ conversations, doors }) => carryingOn(conversations, "c1", "room", () => doors.drain("c1", { ids: ["held"] })),
    ],
    ["a person's press lets go", ({ doors }) => doors.release({ conversationId: "c1", ids: ["held"] })],
    [
        "a person's next message lets go",
        ({ doors }) => doors.say({ voice: "person", turn: { conversationId: "c1", messageId: "next", prompt: "and this", ...PROFILE } }),
    ],
])("held words %s are held until their turn has them, and never told as waiting", async (_, letGo) => {
    const chat = await atRest();
    await letGo(chat);
    // Its turn is claimed and not begun yet, which on a loaded sandbox takes seconds.
    expect(chat.told.filter((said) => said.startsWith("resuming"))).toContain("resuming: later booked");
    await chat.begin();
    expect(chat.told.at(-1)).toBe("running: later booked");
    expect(chat.told.join("\n")).not.toContain("free");
});

test("words let go that nothing can take yet are told as waiting", async () => {
    const { conversations, doors, told } = await atRest();
    await conversations.withRewindLease("c1", () => doors.drain("c1", { ids: ["held"] }));
    expect(told.at(-1)).toBe("idle: held free, later booked");
});
