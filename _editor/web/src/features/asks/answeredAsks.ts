import type { AnsweredAsk } from "@intentic/extension-api";
import { type IconName, isIconName } from "@intentic/ui/icons";
import { computed, type Ref } from "vue";
import { rowsOf } from "../../workbench/views/viewSources";
import { askSources, type RegisteredAskSource } from "./askSources";

/* WHAT CAME OF THE ASKS A PERSON ANSWERED (extension API 2.114.0): what they said yes to and is still to happen, as rows of
   Up next, and what was done, as a panel at Finished's foot. Each opens in place to its source's own card. The Posts &
   actions page listed both until 2027-01-01, beside the asks themselves: a second list of what the board held already, kept
   for the three things only it could do, which are to change one, to put a time to it and to look back. */

/** The cards they stand on, by the ids a board card's own page knows them by (native/BoardCardScreen.vue). */
export const AHEAD = `ahead`;
export const SETTLED = `settled`;

export interface AnsweredRow {
    readonly key: string;
    readonly entry: RegisteredAskSource;
    readonly ask: AnsweredAsk;
    readonly icon: IconName;
}

const rowsFor = (read: `ahead` | `settled`): readonly AnsweredRow[] =>
    askSources().flatMap((entry) =>
        rowsOf(entry, (source) => source[read]?.() ?? []).map((ask) => ({
            key: `${entry.owner}:${ask.id}`,
            entry,
            ask,
            icon: ask.icon !== undefined && isIconName(ask.icon) ? ask.icon : (`check-square` as const),
        })),
    );

export interface AnsweredAsks {
    /** The soonest first; what has no time yet, such as one waiting its turn, leads. */
    readonly ahead: Readonly<Ref<readonly AnsweredRow[]>>;
    /** The newest first; one that never said when is last. */
    readonly settled: Readonly<Ref<readonly AnsweredRow[]>>;
}

export const useAnsweredAsks = (): AnsweredAsks => ({
    ahead: computed(() => rowsFor(`ahead`).toSorted((left, right) => (left.ask.at ?? 0) - (right.ask.at ?? 0))),
    settled: computed(() => rowsFor(`settled`).toSorted((left, right) => (right.ask.at ?? 0) - (left.ask.at ?? 0))),
});
