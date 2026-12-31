import type { Addressed, MissedWake, WakeMode, WakePhase, WakeReadiness } from "../../../models/voice/useWakeListener";
import { type CardWord, cardWord } from "../../../models/voice/wakeWord";
import type { Asks } from "../voice/voiceCards";
import type { PendingWake, SentWake } from "./wakeDelivery";

// WHICH MOMENT OF THE EXCHANGE IT IS, as one answer for everything that draws it (WakeSurface.vue, WakeGlow.vue): what the
// listener and the delivery say, read in the order a person needs it. Words on the card come first, then what is being
// said now, then what became of the last words, then where listening stands. Pure, so the order is pinned by a test rather
// than by a chain of v-ifs.
//
// THE AGENT'S TURN AND THE PERSON'S ARE ONE MOMENT (2026-12-31). The surface came up only once the agent had finished
// speaking, for eight seconds, and went. It is there from the first word of the voice, with what is asked where something is,
// and says whose turn it is in place.

/**
 * - `blocked`: deaf until the page is clicked; `stopped`: it was listening and the microphone went.
 * - `warming`: the sandbox cannot hear yet, and someone spoke or just switched listening on; `ready`: switched on, hearing.
 * - `called`: the name was said, the request has not begun; `speaking`: the agent's voice is heard; `following`: it has
 *   spoken, and no name is needed to answer.
 * - `hearing`: words are being said to it; `writing`: they stopped, the last words are being written down.
 * - `going`: written down, and off by itself in a moment; `held`: the reader has the card in hand, so it stays;
 *   `waiting`: it goes when the reader sends it.
 * - `sent`, `missed`: where the words went, or why they went nowhere; `cancelled`: a spoken "cancel" dropped them.
 */
export type WakeMomentKind =
    | `blocked`
    | `stopped`
    | `warming`
    | `ready`
    | `called`
    | `speaking`
    | `following`
    | `hearing`
    | `writing`
    | `going`
    | `held`
    | `waiting`
    | `sent`
    | `missed`
    | `cancelled`;

/** How long words wait on the card before they go: long enough to read where, short enough not to wait on. */
export const GLANCE_MS = 2000;

/** What the surface knows, as plain values. */
export interface WakeSnapshot {
    readonly phase: WakePhase;
    readonly mode: WakeMode;
    readonly modeUntil: number | undefined;
    readonly modeSpan: number | undefined;
    readonly readiness: WakeReadiness;
    /** Someone spoke before the sandbox could hear: their words are kept. */
    readonly held: boolean;
    readonly addressed: Addressed | undefined;
    readonly missed: MissedWake | undefined;
    readonly pending: PendingWake | undefined;
    readonly sent: SentWake | undefined;
    /** Words a spoken "cancel" just took off the card. */
    readonly cancelled: PendingWake | undefined;
    /** The agent's voice is heard, in the exchange under way. */
    readonly talking: boolean;
    /** What it is asking, while it does and while the answer needs no name. */
    readonly asks: Asks | undefined;
    /** The reader sends spoken words themselves. */
    readonly waitsForSend: boolean;
    /** Listening was switched on here (`on`), or died here (`stopped`), a moment ago. */
    readonly news: `on` | `stopped` | undefined;
}

export interface WakeMoment {
    readonly kind: WakeMomentKind;
    /** The words that are written down. */
    readonly written: string;
    /** The words still being guessed at, said after those. */
    readonly guess: string;
    /** What may be picked, under a question that offers it. */
    readonly options: readonly string[];
    /** What is being said is a word to the card ("send it"), so it presses that button rather than joining the words. */
    readonly presses: CardWord | undefined;
    /** Another role was called over the card, and its request comes after these words. */
    readonly next: string | undefined;
    /** What is said next is taken without the name. */
    readonly open: boolean;
    /** The agent hears the reader now: the surface wears the accent and the window's edge lights. */
    readonly lit: boolean;
    /** When this moment ends by itself (epoch ms), and how long it lasts in all. */
    readonly until: number | undefined;
    readonly span: number | undefined;
}

/**
 * What words said over the card ask of it, or undefined for more of the request: with one place for the words to go (Home's
 * assistant), "new session" is part of what is said.
 */
export const saidToCard = ({ to, instead }: Pick<PendingWake, `to` | `instead`>, text: string): CardWord | undefined => {
    const word = cardWord(text);
    return word === `instead` && instead === undefined && to.route.kind !== `new` ? undefined : word;
};

const QUIET = { written: ``, guess: ``, options: [], presses: undefined, next: undefined, open: false, lit: false, until: undefined, span: undefined } as const;

// Words on the card: what is said over them joins them, presses one of its buttons, or calls somebody else, whose words are
// not this card's to show.
const overCard = (pending: PendingWake, { addressed, mode, waitsForSend }: WakeSnapshot): WakeMoment => {
    const card = { ...QUIET, written: pending.text, next: pending.next, open: mode === `adding` };
    if (addressed !== undefined) {
        const other = addressed.name !== undefined && pending.name !== undefined && addressed.name !== pending.name ? addressed.name : undefined;
        const presses = other === undefined ? saidToCard(pending, addressed.words) : undefined;
        return {
            ...card,
            kind: addressed.settled ? `writing` : `hearing`,
            guess: presses === undefined && other === undefined && pending.next === undefined ? addressed.words : ``,
            presses,
            next: other ?? pending.next,
            open: true,
            lit: true,
        };
    }
    if (pending.until !== undefined) {
        return { ...card, kind: `going`, until: pending.until, span: GLANCE_MS };
    }
    return { ...card, kind: waitsForSend || pending.unsure ? `waiting` : `held` };
};

const listening = ({ mode, modeUntil, modeSpan, readiness, held, addressed, missed, sent, cancelled, talking, asks, news }: WakeSnapshot): WakeMoment | undefined => {
    if (addressed !== undefined) {
        return { ...QUIET, kind: addressed.settled ? `writing` : `hearing`, guess: addressed.words, open: true, lit: true };
    }
    if (mode === `called`) {
        return { ...QUIET, kind: `called`, open: true, lit: true, until: modeUntil, span: modeSpan };
    }
    const asked = asks === undefined ? undefined : { written: asks.question, options: asks.options };
    if (talking) {
        return { ...QUIET, ...asked, kind: `speaking` };
    }
    if (missed !== undefined) {
        return { ...QUIET, kind: `missed`, written: missed.words };
    }
    if (cancelled !== undefined) {
        return { ...QUIET, kind: `cancelled`, written: cancelled.text };
    }
    if (mode === `following`) {
        return { ...QUIET, ...asked, kind: `following`, open: true, until: modeUntil, span: modeSpan };
    }
    if (sent !== undefined) {
        return { ...QUIET, kind: `sent`, written: sent.text };
    }
    if (readiness.state !== `ready`) {
        return held || news === `on` ? { ...QUIET, kind: `warming` } : undefined;
    }
    return news === `on` ? { ...QUIET, kind: `ready` } : undefined;
};

/** The moment to draw, or undefined while there is nothing to say. */
export const wakeMoment = (now: WakeSnapshot): WakeMoment | undefined => {
    if (now.pending !== undefined) {
        return overCard(now.pending, now);
    }
    if (now.phase === `listening`) {
        return listening(now);
    }
    if (now.sent !== undefined) {
        return { ...QUIET, kind: `sent`, written: now.sent.text };
    }
    if (now.phase === `blocked`) {
        return { ...QUIET, kind: `blocked` };
    }
    return now.news === `stopped` ? { ...QUIET, kind: `stopped` } : undefined;
};

/** The words of a line with the space that follows each, so a line of them reads and breaks as the text itself does. */
export const wordsOf = (text: string): string[] => text.match(/\s*\S+\s*/gu) ?? [];

/**
 * How many of a guess's first words were already there in the guess before it. The model rewrites its last words as more is
 * said and rarely the ones before them, so these are drawn as good as written, and the rest as a guess.
 */
export const agreed = (before: string, now: string): number => {
    const was = wordsOf(before);
    const is = wordsOf(now);
    const first = is.findIndex((word, index) => word.trim() !== was[index]?.trim());
    return first === -1 ? is.length : first;
};
