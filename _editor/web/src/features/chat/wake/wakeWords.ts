import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MissedWake, WakeReadiness } from "../../../models/voice/useWakeListener";
import type { Destination } from "./wakeDelivery";
import type { WakeMoment } from "./wakeMoment";

// What the exchange says of itself, in the reader's words. A line that offers something to say quotes it, and the quoted
// words are ones the card answers to in that language (wakeWords.test.ts holds every catalog to it).

/** Where words are bound, as a notification says it: "New session", "Continue in Fix the build". */
export const destinationLabel = (to: Destination): string => {
    const title = to.title ?? t(`chat.wake.untitled`);
    switch (to.route.kind) {
        case `new`:
            return t(`chat.wake.toNew`);
        case `continue`:
            return t(`chat.wake.toContinue`, { title });
        case `answer`:
            return t(`chat.wake.toAnswer`, { title });
    }
};

/** The longest title a place is named with whole; a longer one is cut at a word, its whole on hover. */
const TITLE_MAX = 34;
const cut = (title: string): string => (title.length <= TITLE_MAX ? title : `${title.slice(0, TITLE_MAX).replace(/\s+\S*$/u, ``)}…`);

/** One of the places words may go, as the switch between them names it. */
export const placeLabel = (to: Destination): { readonly label: string; readonly icon: IconName; readonly title?: string } => {
    if (to.route.kind === `new`) {
        return { label: t(`chat.wake.toNew`), icon: `plus` };
    }
    const title = to.title ?? t(`chat.wake.thisChat`);
    const short = cut(title);
    return {
        label: to.route.kind === `answer` ? t(`chat.wake.toAnswer`, { title: short }) : short,
        icon: to.route.kind === `answer` ? `reply` : `comments`,
        ...(short === title ? {} : { title }),
    };
};

/** What a moment's words are filled in with. */
export interface WakeSays {
    readonly word: string;
    readonly readiness: WakeReadiness;
    readonly missed: MissedWake[`why`] | undefined;
    /** Where the words went. */
    readonly sent: Destination | undefined;
    /** What stopped it listening. */
    readonly trouble: string | undefined;
    /** Whole seconds until the words go. */
    readonly seconds: number;
}

// With words on the card, what went nowhere was meant to join them.
const missedLine = ({ missed, word }: WakeSays, onCard = false): string => {
    switch (missed) {
        case `elsewhere`:
            return t(`chat.wake.line.elsewhere`);
        case `misheard`:
            return onCard ? t(`chat.wake.line.notAdded`, { word }) : t(`chat.wake.line.misheard`, { word });
        case `lost`:
            return t(`chat.wake.line.lost`);
        case `timeout`:
        case undefined:
            return t(`chat.wake.line.timeout`, { word });
    }
};

const sentLine = (to: Destination | undefined): string => {
    if (to === undefined || to.route.kind === `new`) {
        return t(`chat.wake.line.sentNew`);
    }
    const title = to.title ?? t(`chat.wake.untitled`);
    return to.route.kind === `answer` ? t(`chat.wake.line.answered`, { title }) : t(`chat.wake.line.sent`, { title });
};

/** The quiet line over the words: what is happening, or what may be said now. */
export const wakeLine = (moment: WakeMoment, says: WakeSays): string => {
    const { word, readiness, seconds } = says;
    if (moment.next !== undefined && says.missed === undefined) {
        return t(`chat.wake.line.next`, { word: moment.next });
    }
    switch (moment.kind) {
        case `blocked`:
            return t(`chat.wake.line.blocked`);
        case `stopped`:
            return t(`chat.wake.line.stopped`);
        case `warming`:
            return readiness.state === `failed` ? t(`chat.wake.line.failed`) : t(`chat.wake.line.kept`);
        case `ready`:
            return t(`chat.wake.line.ready`);
        case `speaking`:
            return t(`chat.voiceReply.speaking`);
        case `following`:
            return t(`chat.wake.line.following`, { word });
        case `called`:
        case `hearing`:
            return readiness.state === `ready` ? t(`chat.wake.line.listening`) : t(`chat.wake.line.late`);
        case `writing`:
            return readiness.state === `ready` ? t(`chat.wake.line.writing`) : t(`chat.wake.line.late`);
        case `going`:
            return t(`chat.wake.line.going`, { seconds });
        case `held`:
            return says.missed === undefined ? t(`chat.wake.line.held`) : missedLine(says, true);
        case `waiting`:
            if (says.missed !== undefined) {
                return missedLine(says, true);
            }
            return moment.open ? t(`chat.wake.line.more`) : t(`chat.wake.line.byName`, { word });
        case `sent`:
            return sentLine(says.sent);
        case `missed`:
            return missedLine(says);
        case `cancelled`:
            return t(`chat.wake.line.cancelled`);
    }
};

const warmingPrompt = (readiness: WakeReadiness): string => {
    switch (readiness.state) {
        case `connecting`:
            return t(`chat.wake.prompt.connecting`);
        case `downloading`:
            return readiness.share === undefined
                ? t(`chat.wake.prompt.loading`)
                : t(`chat.wake.prompt.downloading`, { percent: Math.floor(readiness.share * 100) });
        case `failed`:
            return t(`chat.wake.prompt.failed`);
        case `loading`:
        case `ready`:
            return t(`chat.wake.prompt.loading`);
    }
};

/** What stands where the words will, while there are none; undefined where nothing needs saying. */
export const wakePrompt = (moment: WakeMoment, { word, readiness, trouble }: WakeSays): string | undefined => {
    switch (moment.kind) {
        case `blocked`:
            return t(`chat.wake.prompt.blocked`);
        case `stopped`:
            return trouble;
        case `warming`:
            return warmingPrompt(readiness);
        case `ready`:
            return t(`chat.wake.prompt.ready`, { word });
        case `following`:
            return t(`chat.wake.prompt.following`);
        case `called`:
        case `hearing`:
        case `writing`:
            return t(`chat.wake.prompt.called`);
        case `missed`:
            return t(`chat.wake.prompt.nothing`);
        case `speaking`:
        case `going`:
        case `held`:
        case `waiting`:
        case `sent`:
        case `cancelled`:
            return undefined;
    }
};
