import { DEFAULT_PRIVACY_SHIELD, type PrivacyShieldPolicy, withConversationTrust } from "@intentic/sandbox-contract/schemas/privacy";
import { shieldVerdict } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { heldFleet } from "./held-fleet.testing.js";
import type { HeldTurn } from "./held-turn.js";
import { releasePrivacyHolds } from "./privacy-holds.js";

// An owner trusted a provider on the Privacy shield page after its turn was turned away (2027-01-01), and the message
// stayed held: only the press in that one chat ever sent it.

const NOW = 1_800_000_000_000;
const REFUSED = { kind: "error", code: "privacy-unshielded", message: "The privacy shield is on.", privacyRoute: "runtime" } as const;
const ON: PrivacyShieldPolicy = { ...DEFAULT_PRIVACY_SHIELD, mode: "on" };
const TRUSTED: PrivacyShieldPolicy = { ...ON, trusted: ["claude"] };
const kept: HeldTurn = { reason: "door", ran: false, run: "run-1", input: { prompt: "go", conversationId: "c1", isolated: true, agent: "claude", harness: "native" } };

const fleetUnder = async (first: PrivacyShieldPolicy) => {
    let policy = first;
    const privacyShield = unstubbed<Services["privacyShield"]>("privacyShield", {
        decide: async (egress) => ({ policy, verdict: shieldVerdict(policy, { ...egress, local: false }) }),
    });
    const fleet = await heldFleet({ over: { privacyShield } });
    const tries = new Map<string, string>();
    const sent: string[] = [];
    return {
        ...fleet,
        sent,
        save: (next: PrivacyShieldPolicy) => void (policy = next),
        // A message a person sent, its turn refused with `code` and its words back in the queue.
        refuse: async (code: "privacy-unshielded" | "privacy-instructions" | "sandbox-memory-low" = "privacy-unshielded") => {
            await beginTurn(fleet.conversations, { conversationId: "c1", isolated: true, prompt: "go", profile: { agent: "claude", harness: "native" } }, NOW);
            fleet.conversations.send("c1", { kind: "frame", frame: { ...REFUSED, code } }, NOW);
            await fleet.conversations.send("c1", { kind: "settle" }, NOW + 10).settled;
            fleet.conversations.send("c1", {
                kind: "queue-returned",
                items: [{ id: "m-1", voice: "person", queuedAt: 1, turn: { conversationId: "c1", prompt: "go", agent: "claude", harness: "native" } }],
            });
        },
        release: () => releasePrivacyHolds(fleet.services, tries, async (held) => void sent.push(held.input.conversationId)),
    };
};

test.each([
    ["trusted everywhere", TRUSTED],
    ["let read this conversation", withConversationTrust(ON, "c1", "claude", true)],
    ["under a shield turned off", { ...ON, mode: "off" }],
    ["under a shield that only watches", { ...ON, mode: "watch" }],
] as const)("words the shield turned away go once their provider is %s, and not before", async (_what, policy) => {
    const fleet = await fleetUnder(ON);
    await fleet.refuse();
    await fleet.release();
    expect(fleet.drained).toEqual([]);

    fleet.save(policy);
    await fleet.release();
    expect(fleet.drained).toEqual(["c1"]);
});

test("words turned away again under the same policy wait for a person, and go on the next change to it", async () => {
    const fleet = await fleetUnder(TRUSTED);
    await fleet.refuse("privacy-instructions");
    await fleet.release();
    await fleet.release();
    expect(fleet.drained).toEqual(["c1"]);

    fleet.save({ ...TRUSTED, trusted: ["claude", "codex"] });
    await fleet.release();
    expect(fleet.drained).toEqual(["c1", "c1"]);
});

test("another provider trusted, or words held for something else, let nothing go", async () => {
    const shielded = await fleetUnder({ ...ON, trusted: ["codex"] });
    await shielded.refuse();
    await shielded.release();
    expect(shielded.drained).toEqual([]);

    const short = await fleetUnder(TRUSTED);
    await short.refuse("sandbox-memory-low");
    await short.release();
    expect(short.drained).toEqual([]);
});

test("a turn the sandbox kept whole at the door goes as itself", async () => {
    const fleet = await fleetUnder(ON);
    await fleet.strand(kept, NOW, REFUSED);
    await fleet.release();
    expect(fleet.sent).toEqual([]);
    fleet.save(TRUSTED);
    await fleet.release();
    expect(fleet.sent).toEqual(["c1"]);
});
