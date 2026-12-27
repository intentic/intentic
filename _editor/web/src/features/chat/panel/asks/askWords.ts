import type { useT } from "@intentic/ui/i18n";
import type { PendingAsk, WaitKind } from "../../../../models/conversations/panel/pendingAsks";

type T = ReturnType<typeof useT>;

// The kind of an ask in one word, the board's own pill words, for an ask whose data names nothing shorter.
export const kindWord = (kind: WaitKind, t: T): string => t(`chat.askDock.kind.${kind}`);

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
    if (ask.label === `` || (ask.source !== `need` && ask.kind === `question`)) {
        return undefined;
    }
    return kindWord(ask.source === `need` ? `other` : ask.kind, t);
};

/** The same word where "Needs you" is said already, by the list the ask is in or by the card it heads: only a word that says more. */
export const askSort = (ask: PendingAsk, t: T): string | undefined => (ask.source === `need` || ask.kind === `other` ? undefined : askKind(ask, t));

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
