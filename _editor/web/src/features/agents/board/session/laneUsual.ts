import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { computed } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import { type SessionMark, sessionMark } from "../../../../models/agent-status/ownership";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { providerAccounts } from "../../../../models/providers/providerAccounts";
import { apiKeyName, modelLabelFor } from "../../../../models/providers/providerCatalog";
import { presenceOthers } from "../../../../workbench/presence/usePresence";
import type { LaneGroup } from "../view/laneGroups";
import { type AccountBadge, keyBadge, sessionLogin } from "./accountChip";

// WHAT MOST OF A LANE RUNS ON, SAID ONCE BESIDE ITS NAME (LaneUsual), and by a card only where its own differs. Every card
// said its model and login, so a lane of eight printed fourteen names to say three things, and the one card on another login
// read like the rest (2026-12-27, the owner). Not "same as above" on a repeat: a lane reorders as turns start and end, and a
// card would change its words for what happened to its neighbour.

export interface UsualModel {
    readonly label: string;
    readonly provider: AgentProvider;
    readonly model: string | undefined;
}

/** A login of one provider's: the same person's name at two of them is two accounts. */
export interface UsualLogin {
    readonly badge: AccountBadge;
    readonly provider: AgentProvider;
}

/** What a card's turns run on, as it is spelled everywhere on the board. */
export interface CardSetup {
    readonly model: UsualModel;
    // Undefined for one this sandbox cannot name, and for a colleague's own, whom the card names as its owner.
    readonly login: UsualLogin | undefined;
}

/** What a lane says for its cards; each fact goes up by itself. */
export interface LaneUsual {
    readonly model: UsualModel | undefined;
    readonly login: UsualLogin | undefined;
}

export const cardSetup = ({ provider, model, account }: Pick<FleetAgent, `provider` | `model` | `account`>, owner: SessionMark | undefined): CardSetup => {
    const badge = sessionLogin(providerAccounts.value[provider] ?? [], account, owner).badge ?? keyBadge(apiKeyName(provider));
    return {
        model: { label: model === undefined ? providerLabel(provider) : modelLabelFor(provider, model), provider, model },
        login: badge === undefined ? undefined : { badge, provider },
    };
};

// By what is drawn: two models spelled alike read as one wherever they are said.
const modelKey = (model: UsualModel | undefined): string | undefined => model?.label;
const loginKey = (login: UsualLogin | undefined): string | undefined => (login === undefined ? undefined : `${login.provider} ${login.badge.icon} ${login.badge.label}`);

// From three cards on, since the header's line saves nothing over two.
const GOES_UP_AT = 3;

// The fact more than half the cards share. One already up stays until fewer than half do, or a single card is left, so a
// lane at the edge does not reword its cards on every turn that starts and ends.
const shared = <Fact>(facts: readonly (Fact | undefined)[], keyOf: (fact: Fact | undefined) => string | undefined, up: Fact | undefined): Fact | undefined => {
    const counts = new Map<string, { readonly fact: Fact; count: number }>();
    for (const fact of facts) {
        const key = keyOf(fact);
        if (fact === undefined || key === undefined) {
            continue;
        }
        const seen = counts.get(key);
        if (seen === undefined) {
            counts.set(key, { fact, count: 1 });
        } else {
            seen.count += 1;
        }
    }
    const most = [...counts.values()].find(({ count }) => count * 2 > facts.length);
    if (most !== undefined && facts.length >= GOES_UP_AT) {
        return keyOf(most.fact) === keyOf(up) ? up : most.fact;
    }
    const kept = counts.get(keyOf(up) ?? ``)?.count ?? 0;
    return facts.length > 1 && kept * 2 >= facts.length ? up : undefined;
};

/** What a lane of these cards says for them, given what it said before: the same object while nothing about it changed. */
export const laneUsual = (setups: readonly CardSetup[], was: LaneUsual | undefined): LaneUsual | undefined => {
    const model = shared(setups.map((setup) => setup.model), modelKey, was?.model);
    const login = shared(setups.map((setup) => setup.login), loginKey, was?.login);
    if (model === undefined && login === undefined) {
        return undefined;
    }
    return was !== undefined && model === was.model && login === was.login ? was : { model, login };
};

/** What a card still says under its lane's header, and whether each is news: other than what the header says. */
export interface CardSays {
    readonly model: boolean;
    readonly login: boolean;
    readonly modelIsNews: boolean;
    readonly loginIsNews: boolean;
}

// A CARD THAT SAYS NOTHING RUNS ON WHAT THE HEADER SAYS, so one whose login cannot be named says its model, though that is
// the header's: silent, it would pass for one on the header's login. Another model on the header's own login names the
// model alone, the one thing its reader looks for, which a repeated login pushed down to its mark on a short line.
export const cardSays = (setup: CardSetup, usual: LaneUsual | undefined): CardSays => {
    const modelIsNews = usual?.model !== undefined && modelKey(usual.model) !== modelKey(setup.model);
    const loginIsNews = usual?.login !== undefined && loginKey(usual.login) !== loginKey(setup.login);
    return {
        model: usual?.model === undefined || modelIsNews || (loginIsNews && setup.login === undefined),
        login: setup.login !== undefined && (usual?.login === undefined || loginIsNews),
        modelIsNews,
        loginIsNews: loginIsNews && setup.login !== undefined,
    };
};

/** The one thing the card of an automation's runs says of what it runs on, which it otherwise leaves out: where it is not the header's. */
export const stackSays = (setup: CardSetup, usual: LaneUsual | undefined): `model` | `login` | undefined => {
    const { modelIsNews, loginIsNews } = cardSays(setup, usual);
    if (modelIsNews || (usual?.login !== undefined && setup.login === undefined)) {
        return `model`;
    }
    return loginIsNews ? `login` : undefined;
};

/**
 * What each lane says for its cards. Read off the cards that would say it: the lane's own order and not its panels, whose
 * rows draw no facts, no automation's card, which names what it runs on only beside a header that does, and no private
 * one, which says nothing of what it runs on (SealedCard).
 */
export const useLaneUsual = (host: {
    readonly groupsFor: (lane: FleetLane) => readonly LaneGroup[];
    /** Whether the lanes' cards draw their facts at all. */
    readonly said: () => boolean;
    readonly stacked: (agent: FleetAgent) => boolean;
    readonly me: () => string | undefined;
}): ((lane: FleetLane) => LaneUsual | undefined) => {
    const usualOf = (lane: FleetLane) =>
        computed<LaneUsual | undefined>((was) => {
            if (!host.said()) {
                return undefined;
            }
            const cards = host.groupsFor(lane).flatMap((group) => (group.headed ? [] : group.cards.filter((agent) => agent.seal?.sealed !== true && !host.stacked(agent))));
            return laneUsual(
                cards.map((agent) => cardSetup(agent, sessionMark(agent, host.me(), presenceOthers.value))),
                was,
            );
        });
    const lanes = { attention: usualOf(`attention`), active: usualOf(`active`), finished: usualOf(`finished`) } satisfies Record<FleetLane, unknown>;
    return (lane) => lanes[lane].value;
};
