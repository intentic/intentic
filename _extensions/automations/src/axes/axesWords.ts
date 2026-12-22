import type { AutomationAxes } from "@intentic/sandbox-contract/schemas/automation-axes";
import type { AutomationTarget } from "@intentic/sandbox-contract/schemas/automations";
import { formatDateTime } from "@intentic/extension-ui/format";
import { t } from "../i18n.js";

// THE PAGE'S ONE GRAMMAR. Every row here, a saved automation or what a conversation armed on itself, is said on the same
// three axes (the contract's schemas/automation-axes.ts computes them): when it acts, what runs when it does, how long it
// keeps doing so.
// When is each kind's own sentence (its schedule, its source, its check); these are the words for the other two.

/**
 * What runs, for a saved automation: a new agent, a conversation carried on by its title, a person's own assistant, a
 * notification, or an extension's own handler. (A chain of steps runs only from a workflow's gate, which this page does not list.)
 */
export const runsWords = (target: AutomationTarget | undefined, titleOf: (id: string) => string, assistantOf: (person: string) => string): string => {
    switch (target?.kind) {
        case undefined:
        case `agent`:
            return t(`axes.agent`);
        case `conversation`:
            return t(`automationRow.continues`, { conversation: titleOf(target.conversationId) });
        case `assistant`:
            return assistantOf(target.member);
        case `notify`:
            return t(`automationRow.notifiesYou`);
        case `extension`:
            return t(`automationRow.wakesExtension`, { extension: target.extension, handler: target.handler });
    }
};

/** How long, with the latest it lasts on the reader's own clock where something bounds it. */
export const lastsWords = (axes: AutomationAxes): string => {
    if (axes.when === `until-done`) {
        return t(`axes.untilDone`);
    }
    if (axes.lasts === `once`) {
        return t(`axes.once`);
    }
    const at = axes.endsAt === undefined ? undefined : formatDateTime(axes.endsAt);
    if (axes.lasts === `until-fires`) {
        return at === undefined ? t(`axes.untilFires`) : t(`axes.untilFiresOr`, { at });
    }
    return at === undefined ? t(`axes.forever`) : t(`axes.until`, { at });
};
