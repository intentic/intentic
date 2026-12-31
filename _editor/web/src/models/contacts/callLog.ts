import type { LiveLog, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { formatElapsed } from "@intentic/ui/format";
import type { TypedT } from "@intentic/ui/i18n";

// A CALL AS ITS CONVERSATION REMEMBERS IT, in the reader's language: one line in the timeline (CallLogLine.vue) and the last
// words of its contact's row (ContactList.vue).

export interface CallLogWords {
    readonly words: string;
    /** How long it went on, for one that was answered. */
    readonly lasted: string | undefined;
    /** It came in and nobody took it: what the reader may want to do something about. */
    readonly missed: boolean;
    /** Calling again is what comes next: nobody talked. */
    readonly again: boolean;
}

export const callLogWords = (log: LiveLog, direction: S2sThreadMessage[`direction`], t: TypedT): CallLogWords => {
    if (log.outcome === `answered`) {
        const words = log.people === undefined ? t(log.video ? `calls.log.video` : `calls.log.voice`) : t(`calls.log.group`, { count: log.people });
        return { words, lasted: formatElapsed(log.seconds ?? 0), missed: false, again: false };
    }
    if (direction === `out`) {
        const words = { missed: `calls.log.noAnswer`, declined: `calls.log.declined`, unreachable: `calls.log.unreachable` } as const;
        return { words: t(words[log.outcome]), lasted: undefined, missed: false, again: true };
    }
    if (log.outcome === `declined`) {
        return { words: t(`calls.log.declinedIn`), lasted: undefined, missed: false, again: true };
    }
    return { words: t(log.video ? `calls.log.missedVideo` : `calls.log.missedVoice`), lasted: undefined, missed: true, again: true };
};
