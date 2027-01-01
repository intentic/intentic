import { isPrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import type { Services } from "../../../../composition.js";
import { carryingOn } from "../../../../conversations/actor/conversation-holdings.js";
import { waitingOf } from "../../../../conversations/actor/conversation-queue.js";
import type { HeldRecord } from "../../../../conversations/actor/conversation-state.js";

/* WHAT THE PRIVACY SHIELD TURNED AWAY GOES AGAIN ONCE THE OWNER LETS ITS PROVIDER READ IT. The refusal hands the words
   back to the queue, and only the press in that chat's own strip sent them: an owner who trusted the provider on the
   Privacy shield page, or turned the shield off there, came back to a card still reading Privacy hold and a chat still
   reading Refused before it ran (2027-01-01: one of them pressed both, over and over, before finding Send again). Every
   policy saved wakes the resume pass (resume-nudges.ts), which asks the shield's own verdict.

   A verdict that still masks or refuses lets nothing go: what was refused under it is refused again. What does go is let
   go once under one policy (`tried`), so words turned away again for a reason the verdict does not hold wait for a person. */

// What this release let go in each conversation, and under which policy.
export type PrivacyTries = Map<string, string>;

interface PrivacyHold {
    readonly conversationId: string;
    // What was held: the waiting messages' ids, or the kept turn's run.
    readonly what: readonly string[];
    // The provider it names, where it names one: the conversation's own otherwise.
    readonly provider: string | undefined;
    readonly send: () => Promise<void>;
}

// A person's words in a refused queue, or a turn the sandbox kept whole at the door, where the shield is what refused it.
const privacyHolds = (services: Services, sendKept: (held: HeldRecord) => Promise<void>): readonly PrivacyHold[] => {
    const refused = (conversationId: string): boolean => {
        const ending = services.agents.entry(conversationId)?.ending;
        return ending?.kind === "failed" && isPrivacyRefusal(ending.code);
    };
    const queues = services.conversations.refused().flatMap(({ conversationId }): PrivacyHold[] => {
        const waiting = waitingOf(services.conversations.queued(conversationId));
        const ids = waiting.map((item) => item.id);
        // Releasing ends the hold the card stated, so the words are a turn on its way until it begins.
        const send = (): Promise<void> => carryingOn(services.conversations, conversationId, "privacy", () => services.turns.drain(conversationId, { ids }));
        return refused(conversationId) ? [{ conversationId, what: ids, provider: waiting[0]?.turn.agent, send }] : [];
    });
    const doors = services.conversations.stranded().flatMap(({ conversationId, record }): PrivacyHold[] =>
        record.reason === "door" && !record.fired && refused(conversationId)
            ? [{ conversationId, what: [record.run ?? String(record.recordedAt)], provider: record.input.agent, send: () => sendKept(record) }]
            : [],
    );
    return [...queues, ...doors];
};

/** Lets go what the privacy shield's refusal held, in every conversation whose provider may now read it. `sendKept` sends a turn the sandbox kept whole, as the pass's own dispatch does. */
export const releasePrivacyHolds = async (services: Services, tried: PrivacyTries, sendKept: (held: HeldRecord) => Promise<void>): Promise<void> => {
    for (const { conversationId, what, provider: named, send } of privacyHolds(services, sendKept)) {
        const entry = services.agents.entry(conversationId);
        if (entry === undefined || services.conversations.state(conversationId)?.phase.kind !== "idle") {
            continue;
        }
        const provider = named ?? entry.profile.provider;
        // Asked as of a route the shield reads, where it refuses nothing for the route itself: a pass or a watch here is one on
        // any route, and the turn finds its own.
        const { policy, verdict } = await services.privacyShield.decide({ provider, conversationId, route: "gateway" });
        const key = JSON.stringify([what, policy.mode, policy.trusted, policy.conversations]);
        if (!(verdict.kind === "pass" || verdict.kind === "watch") || tried.get(conversationId) === key) {
            continue;
        }
        tried.set(conversationId, key);
        services.logger.info({ conversationId, provider, verdict: verdict.kind }, "resume pass: what the privacy shield held goes again, its provider may read it now");
        await send();
    }
};
