import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { type Need, NeedSchema } from "@intentic/sandbox-contract/schemas/needs";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { transcriptPageOf } from "../sessions/agent-transcript.js";
import { type LiveRun, RUNS } from "./actor/conversation-holdings.js";
import { memoryFleet } from "./registry/agents-registry.testing.js";
import type { PersistedAgent } from "./registry/agents-store.js";
import { transcriptPageAnswer } from "./transcript-page-answer.js";

// What a page of a chat carries besides its last turns: the cards a gate still waits on an answer to, however far back.

const agent = unstubbed<PersistedAgent>("agent", { id: "c1" });
const gateNeed = (id: string, over: Partial<Need> = {}): Need =>
    NeedSchema.parse({
        id,
        conversationId: "c1",
        title: "Run this?",
        status: "open",
        createdAt: 1,
        updatedAt: 1,
        subject: {
            kind: "asked",
            gate: "command",
            source: "posture",
            standing: "any",
            key: `k-${id}`,
            words: { doing: "running this", notYet: "It has not run yet", again: "Run it again.", declinedSo: "it did not run" },
            card: { kind: "permission", requestId: "", toolName: "Bash" },
        },
        ...over,
    });
const card = (requestId: string): TranscriptRow => ({ role: "assistant", text: "", permission: { requestId, toolName: "Bash", status: "pending" } });
// Thirty turns, with a card in the third and one in the sixth.
const RECORD: TranscriptRow[] = Array.from({ length: 30 }, (_, turn): TranscriptRow[] => [
    { role: "user", text: `q${turn}` },
    { role: "assistant", text: `a${turn}` },
    ...(turn === 3 ? [card("need-old")] : turn === 6 ? [card("need-near")] : []),
]).flat();

const pageOf = async (needs: readonly Need[], input: { readonly before?: number; readonly turns?: number } = {}, running?: readonly TranscriptRow[]) => {
    const { conversations } = memoryFleet();
    if (running !== undefined) {
        conversations.holdings(RUNS).hold("c1", "c1", unstubbed<LiveRun>("run", { id: "r1", done: false, rows: running, expired: () => false }));
    }
    const services: Pick<Services, "transcripts" | "conversations" | "needs"> = {
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { page: (_agent, window) => transcriptPageOf(RECORD, window) }),
        conversations,
        needs: unstubbed<Services["needs"]>("needs", {
            get: async (id) => needs.find((need) => need.id === id),
            list: async ({ conversationId, open }) => needs.filter((need) => need.conversationId === conversationId && (open !== true || need.status === "open")),
        }),
    };
    const { messages, live } = await transcriptPageAnswer(services, agent, { id: "c1", turns: 5, ...input });
    return { opens: messages[0]?.text, waits: messages.flatMap(({ permission }) => (permission?.status === "pending" ? [permission.requestId] : [])), live };
};

test("the newest page reaches back to every card that still waits, and a page further up is only a page", async () => {
    expect(await pageOf([])).toEqual({ opens: "q25", waits: [], live: undefined });
    expect(await pageOf([gateNeed("need-old"), gateNeed("need-near")])).toEqual({ opens: "q3", waits: ["need-old", "need-near"], live: undefined });
    expect(await pageOf([gateNeed("need-old"), gateNeed("need-near")], { before: 40 })).toMatchObject({ opens: "q14" });
});

test("a card answered, or another conversation's, is not read back to; nor one the running turn draws again", async () => {
    expect(await pageOf([gateNeed("need-old", { status: "met" }), gateNeed("need-near")])).toMatchObject({ opens: "q6", waits: ["need-near"] });
    expect(await pageOf([gateNeed("need-old", { conversationId: "c2" })])).toMatchObject({ opens: "q25" });
    expect(await pageOf([gateNeed("need-old")], {}, [card("need-old")])).toEqual({ opens: "q25", waits: [], live: "r1" });
});
