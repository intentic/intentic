import type { Alert } from "@intentic/sandbox-contract/schemas/alerts";
import { shallowReactive, shallowRef } from "vue";

// What the person has made of the alerts so far, in this window: the choice they stand on, their own words for each, and
// which card they folded. Kept beside the card rather than in it, so a second alert taking the front, or the card folding,
// loses nothing that was typed.

interface AlertDraft {
    /** The choice in the box. */
    readonly choice: string;
    /** Words typed over a choice's own, by choice; one untouched has none. */
    readonly words: ReadonlyMap<string, string>;
    readonly folded: boolean;
    /** They went to it, typed in it, picked or folded: it needs no second ring. */
    readonly touched: boolean;
}

// allow(module-state): the drafts of the alerts this window holds, forgotten as each alert goes
const drafts = shallowReactive(new Map<string, AlertDraft>());

// allow(module-state): the last ask to put the caret in the card, one per press of its shortcut
export const alertFocusAsked = shallowRef(0);

const NOTHING: ReadonlyMap<string, string> = new Map();
const draftOf = (alert: Alert): AlertDraft => drafts.get(alert.id) ?? { choice: alert.choices[0]?.id ?? ``, words: NOTHING, folded: false, touched: false };
const change = (alert: Alert, next: Partial<AlertDraft>): void => void drafts.set(alert.id, { ...draftOf(alert), touched: true, ...next });

export const alertChoice = (alert: Alert): string => draftOf(alert).choice;
export const alertFolded = (alert: Alert): boolean => draftOf(alert).folded;
export const alertTouched = (alert: Alert): boolean => draftOf(alert).touched;

/** What a choice sends now: the person's words for it, or its own. */
export const alertWords = (alert: Alert, choice: string = alertChoice(alert)): string =>
    draftOf(alert).words.get(choice) ?? alert.choices.find((entry) => entry.id === choice)?.text ?? ``;

/** Whether the words in the box are the person's own rather than the choice as it was written. */
export const alertEdited = (alert: Alert): boolean => {
    const choice = alertChoice(alert);
    return alertWords(alert, choice) !== (alert.choices.find((entry) => entry.id === choice)?.text ?? ``);
};

export const pickAlertChoice = (alert: Alert, choice: string): void => change(alert, { choice });
export const writeAlertWords = (alert: Alert, text: string): void => change(alert, { words: new Map(draftOf(alert).words).set(alertChoice(alert), text) });
export const foldAlert = (alert: Alert, folded: boolean): void => change(alert, { folded });

/** The shortcut and the desktop app's notification: open the card and put the caret in it. */
export const goToAlert = (alert: Alert): void => {
    foldAlert(alert, false);
    alertFocusAsked.value += 1;
};

/** Lets go of every alert's draft but these. */
export const keepAlertDrafts = (ids: ReadonlySet<string>): void => {
    for (const id of drafts.keys()) {
        if (!ids.has(id)) {
            drafts.delete(id);
        }
    }
};
