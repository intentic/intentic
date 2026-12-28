import type { useT } from "@intentic/ui/i18n";
import { attentionReason } from "../../../../models/agent-status/agentStatus-attention";
import type { AgentStanding } from "../../../../models/agent-status/agentStatus-standing";
import type { PendingAsk, WaitKind } from "../../../../models/conversations/panel/pendingAsks";

type T = ReturnType<typeof useT>;

// The kind of an ask in one word, the board's own pill words, for an ask whose data names nothing shorter.
export const kindWord = (kind: WaitKind, t: T): string => t(`chat.askDock.kind.${kind}`);

/** What another chat waits on, in the word its own card and its row on the board say ("Permission", "Limit", "Held"). */
export const callerWord = (agent: AgentStanding, kind: WaitKind, t: T): string => attentionReason(agent) ?? kindWord(kind, t);

/** The few words an ask's line or its stub says for it: its own label, else what kind of ask it is. */
export const askLabel = (ask: PendingAsk, t: T): string => {
    if (ask.label !== ``) {
        return ask.label;
    }
    return kindWord(ask.source === `need` ? `other` : ask.kind, t);
};

/** The word for what an ask is, before its own few words on its line; none where those words already are that word, or say it as a question's own do. */
export const askKind = (ask: PendingAsk, t: T): string | undefined => {
    if (ask.source === `card` && ask.field === `pageAsk` && ask.label !== ``) {
        return t(`chat.askDock.kind.page`);
    }
    if (ask.source === `child`) {
        return callerWord(ask.child, ask.kind, t);
    }
    if (ask.label === `` || (ask.source !== `need` && ask.kind === `question`)) {
        return undefined;
    }
    return kindWord(ask.source === `need` ? `other` : ask.kind, t);
};

/** The same word where "Needs you" is said already, by the list the ask is in or by the card it heads: only a word that says more. */
export const askSort = (ask: PendingAsk, t: T): string | undefined => {
    if (ask.source === `need` || (ask.source !== `child` && ask.kind === `other`)) {
        return undefined;
    }
    const word = askKind(ask, t);
    return word === t(`agents.agentStatus.needsYou`) ? undefined : word;
};

/** Why it is asked, in the agent's own words where it gave any: what a bare name in a list ("GitHub", "NPM_TOKEN") leaves out. */
export const askWhy = (ask: PendingAsk): string | undefined => {
    if (ask.source === `need`) {
        return ask.need.why;
    }
    if (ask.source !== `card`) {
        return undefined;
    }
    const { capabilityOffer, paymentOffer, cardOffer, credentialOffer, browserHelp } = ask.message;
    return (capabilityOffer ?? paymentOffer ?? cardOffer ?? credentialOffer)?.offer.why ?? browserHelp?.message;
};
