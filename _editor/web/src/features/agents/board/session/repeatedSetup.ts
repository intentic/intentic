import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import type { SessionMark } from "../../../../models/agent-status/ownership";
import { cardKey } from "../../../../models/fleet/board/childFold";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { apiKeyName, modelLabelFor } from "../../../../models/providers/providerCatalog";
import { type AccountBadge, keyBadge, sessionLogin } from "./accountChip";

// A CARD LEAVES OUT ITS MODEL AND LOGIN WHERE THE CARD RIGHT ABOVE IT SHOWS THE SAME ONES (2026-12-27, the owner), so a run
// of them says it once and the next card to say anything runs on something else. Both or neither: with one of the two left
// out, a reader looks for the model on one card above and for the login on another. Right above, and no further: a card
// that does not say what it runs on ends the run, and so does one with its agents' rows under it, which say theirs.
// Said once beside the lane's name instead, for a few hours the same day, it was hard to reason about: what a card ran on
// stood at the top of the lane, and only for most of it.

/** What a card's facts line says its turns run on, and whose login or key pays. */
export interface CardSetup {
    readonly model: string;
    // Undefined for one the sandbox cannot name, and for a colleague's own, whom the card names as its owner (sessionLogin).
    readonly account: AccountBadge | undefined;
}

export const cardSetup = (
    { provider, model, account }: Pick<FleetAgent, `provider` | `model` | `account`>,
    owner: SessionMark | undefined,
): CardSetup => ({
    model: model === undefined ? providerLabel(provider) : modelLabelFor(provider, model),
    account: sessionLogin(providerAccounts.value[provider] ?? [], account, owner).badge ?? keyBadge(apiKeyName(provider)),
});

export interface SetupReading {
    /** What the card says it runs on; undefined for one that does not say, an automation's or a private one. */
    readonly setupOf: (card: FleetAgent) => CardSetup | undefined;
    /** Whether rows of its own agents stand between the card and the next. */
    readonly hasTray: (card: FleetAgent) => boolean;
}

/** The cards, by cardKey, whose model and login the card right above them shows. */
export const repeatedSetups = (cards: readonly FleetAgent[], { setupOf, hasTray }: SetupReading): ReadonlySet<string> => {
    const repeated = new Set<string>();
    let above: string | undefined;
    for (const card of cards) {
        const setup = setupOf(card);
        const words = setup === undefined ? undefined : JSON.stringify([setup.model, setup.account?.icon, setup.account?.label]);
        if (words !== undefined && words === above) {
            repeated.add(cardKey(card));
        }
        above = hasTray(card) ? undefined : words;
    }
    return repeated;
};
