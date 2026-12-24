import { checks } from "./invariant.js";
import type { JournalEntry, TurnJournal } from "../store/journals/turn-journal.js";
import { unstubbed } from "@intentic/testing";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";

const NOW = 1_800_000_000_000;
const ENTRY: JournalEntry = { kind: "turn", startedAt: NOW, attempts: 0, turn: { conversationId: "c1", prompt: "go" } };
const FIRE: JournalEntry = { kind: "automation", startedAt: NOW, attempts: 0, automationId: "c1", conversationId: "c1" };
const LIVE = { conversationId: "c1", startedAt: NOW - 60_000 };

test.each([
    ["journalled", [ENTRY], LIVE, false],
    ["with no entry", [], LIVE, true],
    ["younger than the grace, its write still queued", [], { ...LIVE, startedAt: NOW - 1_000 }, false],
    ["with only an automation fire's entry", [FIRE], LIVE, true],
    // A loop's iteration: its loop keeps its own books and starts the next one after a restart.
    ["unjournalled on purpose", [], { ...LIVE, journalled: false }, false],
] as const)("a live turn %s", async (_what, entries, live, reported) => {
    const [check] = checks({
        turnJournal: unstubbed<TurnJournal>("journal", { list: async () => [...entries] }),
        conversations: unstubbed<ConversationActors>("conversations", {}),
        live: () => [live],
        now: () => NOW,
    });
    const failures: string[] = [];
    const fail = (message: string): never => {
        failures.push(message);
        throw new Error(message);
    };
    await Promise.resolve(check?.run({ moment: "sweep", fail })).catch(() => undefined);
    expect(failures).toEqual(reported ? [expect.stringMatching(/1 live turn\(s\).*c1/)] : []);
});
