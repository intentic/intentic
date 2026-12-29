import { type AutomationSummary, isUrlSource, type WatchKind, type WatchSource, watchSentence } from "@intentic/sandbox-contract/schemas/automations";
import { firstLineOf } from "./shelves/grouping";
import { t } from "./i18n.js";

// How a watch reads on the page: what it looks at, and where that stands.

/**
 * The source in a few words: a page's address, or a contributed kind's own sentence ("npm bun@>=1.4.3", "GitHub releases
 * of oven-sh/bun"), as the extension that checks it declares it. A kind no extension here declares any more reads as its
 * id and its parameters, so the row still says what it watched.
 */
export const sourceLabel = (source: WatchSource, kinds: readonly WatchKind[]): string => {
    if (isUrlSource(source)) {
        return source.select === undefined ? source.url : t(`watch.pageMatching`, { url: source.url, select: source.select });
    }
    return watchSentence(
        kinds.find((kind) => kind.id === source.kind),
        source,
    );
};

/** Where a ready-made check stands: what it sees or still waits for, since when that has held, and when it last looked. */
export interface Standing {
    readonly text: string;
    readonly since?: number;
    readonly checkedAt?: number;
}

/**
 * Where the thing an automation watches stands now, which its row leads with instead of its prompt. A ready-made check
 * answers in words for a reader: a version, a page's text, what it is still waiting for. A guard's printout is a script's
 * brief for the agent it wakes ("job x-grow · pass 1798485780081"), so it is no standing and stays with the check
 * (detail/CheckRow.vue). A failing check's own sentence wins over an older value, since `waiting` is what the LAST one said.
 */
export const standingOf = ({ source, watch }: Pick<AutomationSummary, `source` | `watch`>): Standing | undefined => {
    if (source === undefined) {
        return undefined;
    }
    if (watch === undefined) {
        return { text: t(`watch.notChecked`) };
    }
    const { waiting, value, changedAt, checkedAt } = watch;
    // A release's name and its address come on two lines, or a whole page: the first is what it stands at.
    const text = firstLineOf(waiting ?? value ?? ``);
    if (text === ``) {
        return undefined;
    }
    return waiting === undefined && changedAt !== undefined ? { text, since: changedAt, checkedAt } : { text, checkedAt };
};
