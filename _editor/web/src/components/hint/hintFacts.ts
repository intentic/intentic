import type { IconName } from "@intentic/ui";

/** One thing on a record's card (HintFacts.vue): when it was made, by whom, until when. */
export interface RecordFact {
    readonly icon: IconName;
    readonly text: string;
    /** An address or a host, set as it is written rather than opening on a capital. */
    readonly verbatim?: boolean;
}
