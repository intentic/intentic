import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import type { ConversationEvent } from "../../../../conversations/actor/conversation-decide.js";
import { memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { noteOwnLink } from "../../../../system/listeners/own-link.js";
import type { HeldTurn } from "./held-turn.js";
import { holdsAnything, nudgeResumesOn, wakesResumePass } from "./resume-nudges.js";

// What wakes the pass is a hold it may now fire or a queue it may now let go, never its own acts on them. Read off real
// actors through `observe`, as the daemon wires it.
const watched = () => {
    const { conversations } = memoryFleet();
    const woke: ConversationEvent["kind"][] = [];
    conversations.observe((_id, event, before, after) => {
        if (wakesResumePass(event, before, after)) {
            woke.push(event.kind);
        }
    });
    return { conversations, woke };
};

const STOPPED: HeldTurn = { input: { conversationId: "c1", prompt: "go on" }, reason: "stopped", ran: true };
const turn = { conversationId: "c1", prompt: "later" };

describe("wakesResumePass", () => {
    it("wakes on a hold recorded, and not on the pass's own fire or drop of it", () => {
        const { conversations, woke } = watched();
        conversations.send("c1", { kind: "turn-held", held: STOPPED });
        const held = conversations.state("c1")?.resume.held;
        expect(held).toMatchObject({ reason: "stopped" });
        if (held === undefined) {
            return;
        }
        conversations.send("c1", { kind: "held-fired", ladder: true, judged: held });
        conversations.send("c1", { kind: "resume-dropped" });
        expect(woke).toEqual(["turn-held"]);
    });

    // The pass puts what it read of the records on the hold it read (held-verdict.ts): its own act, which wakes nothing.
    it("wakes on a pick of where a spent allowance's hold goes, and not on the pass's own reading of it", () => {
        const { conversations, woke } = watched();
        conversations.send("c1", { kind: "turn-held", held: { input: { conversationId: "c1", prompt: "go on" }, reason: "limit", ran: true, reopensAt: 100 } });
        const held = conversations.state("c1")?.resume.held;
        if (held === undefined) {
            throw new Error("expected a hold");
        }
        expect(conversations.send("c1", { kind: "held-read", judged: held, reading: { at: 160_000, reopensAt: 100 } }).reply).toBe(true);
        conversations.send("c1", { kind: "held-repointed", account: "acct-b", carry: true });
        expect(woke).toEqual(["turn-held", "held-repointed"]);
    });

    it("wakes on words booked or queued, on a land let go, and on a rewind over", () => {
        const { conversations, woke } = watched();
        conversations.send("c1", { kind: "queue-scheduled", item: { id: "m1", voice: "person", queuedAt: 1, turn }, booking: { until: 10 } });
        conversations.send("c1", { kind: "land-leased" });
        conversations.send("c1", { kind: "land-released" });
        conversations.send("c1", { kind: "rewind-leased" });
        conversations.send("c1", { kind: "rewind-released" });
        expect(woke).toEqual(["queue-scheduled", "land-released", "rewind-released"]);
    });
});

// The pass's backstop beats only while this answers true: a held turn or booked words are something it may have to
// catch a later move of, and with each one gone there is nothing left for it.
describe("holdsAnything", () => {
    it("holds while a turn is held or words are booked, and nothing once both are gone", () => {
        const { conversations } = memoryFleet();
        const seen = [holdsAnything(conversations)];
        conversations.send("c1", { kind: "turn-held", held: STOPPED });
        seen.push(holdsAnything(conversations));
        conversations.send("c1", { kind: "resume-dropped" });
        conversations.send("c2", { kind: "queue-scheduled", item: { id: "m1", voice: "person", queuedAt: 1, turn: { ...turn, conversationId: "c2" } }, booking: { until: 10 } });
        seen.push(holdsAnything(conversations));
        conversations.send("c2", { kind: "queue-taken", ids: ["m1"] });
        seen.push(holdsAnything(conversations));
        expect(seen).toEqual([false, true, true, false]);
    });
});

// The internet back is heard the moment this sandbox's link to its edge is, rather than at the pass's next look for it.
test("the link to the edge coming up wakes the pass, until it is unwired", () => {
    let nudges = 0;
    const silent = () => () => undefined;
    const unhear = nudgeResumesOn(
        {
            conversations: memoryFleet().conversations,
            events: unstubbed<Services["events"]>("events", { subscribe: silent }),
            sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { onSet: silent }),
            headroom: unstubbed<Services["headroom"]>("headroom", { onChange: silent }),
            privacyShield: unstubbed<Services["privacyShield"]>("privacyShield", { onPolicySet: silent }),
        },
        { nudge: () => void (nudges += 1) },
    );
    noteOwnLink(false);
    expect(nudges).toBe(0);
    noteOwnLink(true);
    expect(nudges).toBe(1);
    unhear();
    noteOwnLink(false);
    noteOwnLink(true);
    expect(nudges).toBe(1);
});
