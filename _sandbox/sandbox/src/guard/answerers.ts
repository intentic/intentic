import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";

/* WHO MAY ANSWER A CARD ADDRESSED TO SOMEBODY, read off the card's own frame, so a gate's ask admits the same people
   whichever door its answer comes in by and across a restart (needs/queued/queued-need.ts): a credential's release, the
   approvers it names; a payment, a card purchase and a loosened guard, the bound owner alone. 2026-12-21: each gate wrote
   its own check where it raised its card, and only a credential's was written again for the restored one, so after a
   restart any member could answer a payment the owner alone could before it. */

// The permission cards whose yes changes a guard of the owner's own, by the tool each names, and what that yes would do.
const LOOSENS: ReadonlyMap<string, string> = new Map([
    ["secrets.hosts", "loosen a secret's host guard"],
    ["secrets.programs", "loosen a secret's program guard"],
    // An agent's press on an action whose button is the owner's alone (manage/manage-gate.ts).
    ["manage.system.reclaimMemory", "have this sandbox give memory back"],
]);

/** What only the owner may do by answering this card; undefined for a card anyone who sees it may answer. */
export const ownersAlone = (frame: AgentEvent): string | undefined => {
    switch (frame.kind) {
        case "payment_offer":
            return "approve a payment from this sandbox's wallet";
        case "card_offer":
            return "approve a card purchase from this sandbox";
        case "permission":
            return LOOSENS.get(frame.toolName);
        default:
            return undefined;
    }
};

/** Approvers as "alice@corp.com or bob@corp.com", written out rather than counted, since "one of 2 approvers" gives nobody anything to act on. Pure. */
export const nameApprovers = (approvers: readonly string[]): string =>
    approvers.length <= 1 ? (approvers[0] ?? "") : `${approvers.slice(0, -1).join(", ")} or ${approvers.at(-1) ?? ""}`;

// Compared against the identity the daemon verified on the reply. Lowercased both sides: a Google `email` claim is not
// guaranteed lowercase, and the roster normalizes on write.
const isOne = (people: readonly string[], email: string | undefined): boolean =>
    email !== undefined && people.some((person) => person.toLowerCase() === email.toLowerCase());

/**
 * The check a card addressed to somebody is parked with, or undefined for one that is not. `owner` is the bound owner,
 * undefined on a daemon nobody signs in to, where its one person answers. Pure.
 */
export const answerersOf = (frame: AgentEvent, owner: string | undefined): ((caller: { readonly email: string } | undefined) => string | undefined) | undefined => {
    if (frame.kind === "credential_offer") {
        const { approvers, subject } = frame.offer;
        const only = `Only ${nameApprovers(approvers)} can release "${subject}"`;
        return (caller) => {
            if (caller === undefined) {
                return `${only}, and this request carries no signed-in identity.`;
            }
            return isOne(approvers, caller.email) ? undefined : `${only}.`;
        };
    }
    const alone = ownersAlone(frame);
    if (alone === undefined) {
        return undefined;
    }
    return (caller) => (owner === undefined || isOne([owner], caller?.email) ? undefined : `Only the owner (${owner}) can ${alone}.`);
};
