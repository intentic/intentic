import type { IconName } from "@intentic/ui";
import {
    computed,
    type ComputedRef,
    type InjectionKey,
    inject,
    onScopeDispose,
    provide,
    reactive,
    shallowReactive,
    type ShallowRef,
    shallowRef,
    watch,
} from "vue";
import type { QuestionPicks } from "../../../../models/conversations/session/cardReplies";
import type { PendingAttachment } from "../../drafts/useChatAttachments";

// ONE LINE OVER THE COMPOSER, THE REST AS ICONS ON IT. Every panel over the message box is a line of the dock, and until
// 2026-12-27 the lines stood one over the other: five questions, a land and a server left running took 473px of a 572px
// pane, and the reply that asked was gone behind them. Now the most pressing one stands, whole, and the others are a row of
// small icons at its end; a press on one stands it instead, and the dock is one line tall whatever is in it.
//
// WHO STANDS is decided here for all of them. Each line says which seat it has and what it is about; the seat's place in
// the order below decides, until the reader picks another. That holds until something more pressing that they have not seen
// arrives: that is the next step there is, so it comes up by itself. There is no folding the line away (taken out
// 2026-12-28, a day after the dock became one line): it is no taller than the icons it folded to.

/** What a line's glyph says at a glance: the agent waits on the reader, done, under way, a risk, a failure, or a fact. */
export type DockTone = `ask` | `done` | `busy` | `warning` | `danger` | `quiet`;

/** The ink of each tone, for a line's glyph and for its icon while another line stands. */
export const DOCK_INK = {
    ask: `text-accent`,
    done: `text-success`,
    busy: `text-link`,
    warning: `text-warning`,
    danger: `text-danger`,
    quiet: `text-subtle`,
} as const satisfies Record<DockTone, string>;

// The order, most pressing first:
//
// | Seat      | What it is                                          | Why it ranks here                             |
// | --------- | --------------------------------------------------- | --------------------------------------------- |
// | `ask`     | A card, a need or a child waiting on a person       | A turn is parked on it                        |
// | `held`    | A message kept back for memory                      | The reader's own words have not gone          |
// | `stopped` | A turn that stopped, and the way on or out          | Nothing goes on until it is pressed           |
// | `stuck`   | A command left at a prompt                          | It never ends by itself                       |
// | `asked`   | What the last reply asked                           | The next message answers it                   |
// | `reader`  | Somebody asking to read a private chat              | Somebody waits, though not the agent          |
// | `land`    | Its work to land, commit or push; its archive       | Done, and the reader's to take on             |
// | `offered` | What the last reply offered besides                 | Nobody has to answer                          |
// | `running` | What a finished turn left going                     | It goes on without the reader                 |
export const DOCK_SEATS = [`ask`, `held`, `stopped`, `stuck`, `asked`, `reader`, `land`, `offered`, `running`] as const;
export type DockSeat = (typeof DOCK_SEATS)[number];

/**
 * What the next message takes with it from a line: the answers given there and not sent yet, whatever it says and whichever
 * line stands, since it takes the turn and the questions with it (until 2026-12-28 one sent with half of them given lost
 * those), and which of several questions it was written under.
 */
export interface DockAlong {
    /** What sending does, for the send button's hover, where answers go with it. */
    readonly hint: string | undefined;
    /** Whether a file given with one of them is still going up; the message waits for it as for one of its own. */
    readonly uploading: boolean;
    /** Stores the secrets among them, before `carry`: whether they are. Where not, nothing goes. None where there is no secret. */
    readonly store: (() => Promise<boolean>) | undefined;
    /** The message with those before it, and the files given with them; the answers are spent by this. */
    readonly carry: (message: string) => { readonly text: string; readonly files: readonly PendingAttachment[] };
}

/**
 * What is in the message box, for a press on a line that sends: it takes that along, as the box's own send takes the
 * answers given on the line (`DockAlong`), so both go in one message whichever of the two is pressed (dockAnswer.ts).
 */
export interface DockBox {
    /** Whether something is in it, for the agent and for now: not a command, an edit, or words with a time of their own. */
    readonly rides: ComputedRef<boolean>;
    /** It cannot go yet, for a file on its way up or one that failed, so no press that takes it can; the line under the box says why. */
    readonly stuck: ComputedRef<boolean>;
    /** Sends it with the answers given over it. */
    readonly send: () => void;
    /** Answers the card `requestId` with what was picked on it and what is in the box beside that; whether the card took it. */
    readonly answer: (requestId: string, picked: QuestionPicks) => Promise<boolean>;
}

export interface DockEntry {
    readonly seat: DockSeat;
    /** What it is about, by keys that stay the same while it is the same thing: one the reader has not seen brings an asking line up. */
    readonly about: readonly string[];
    readonly icon: IconName;
    readonly tone: DockTone;
    readonly spin?: boolean | undefined;
    /** Its few words, as its icon's hover says them. */
    readonly label: string;
    /** How many things it stands for, on its icon where that is more than one. */
    readonly count?: number | undefined;
    /** What an empty message box says under it: only a line of questions, which the next message is the reply to (dockAnswer.ts). */
    readonly reply?: string | undefined;
    readonly along?: DockAlong | undefined;
}

/** The line the reader brought up last, and what they had seen by then. */
export interface DockKept {
    readonly seat: DockSeat;
    readonly seen: readonly string[];
}

const ASKING: ReadonlySet<DockTone> = new Set([`ask`, `warning`, `danger`]);
const askedIn = (lines: readonly DockEntry[]): readonly string[] => lines.filter(({ tone }) => ASKING.has(tone)).flatMap(({ about }) => about);
const unseenIn = (lines: readonly DockEntry[], seen: readonly string[]): boolean => askedIn(lines).some((key) => !seen.includes(key));

/** The line that stands, of `lines` in their order; undefined with none. */
export const standingLine = (lines: readonly DockEntry[], kept: DockKept | undefined): DockEntry | undefined => {
    if (kept === undefined) {
        return lines[0];
    }
    const at = lines.findIndex(({ seat }) => seat === kept.seat);
    return at >= 0 && !unseenIn(lines.slice(0, at), kept.seen) ? lines[at] : lines[0];
};

/** A strip over the composer that is not the dock (ComposerStrips), as an icon beside the dock's own. */
export interface StripMark {
    readonly key: string;
    readonly icon: IconName;
    readonly label: string;
    /** The one drawn now, in the dock's place. */
    readonly on: boolean;
    readonly press: () => void;
}

export interface Dock {
    readonly lines: ComputedRef<readonly DockEntry[]>;
    readonly shown: ComputedRef<DockEntry | undefined>;
    /** Whether there is anything besides the line that stands, so the icons have something to switch to. */
    readonly several: ComputedRef<boolean>;
    /** Stands this seat's line, now if it is there and as soon as it is if not. */
    readonly pick: (seat: DockSeat) => void;
    /** Everything the lines ask now, and whether they ask something not among `seen`. */
    readonly asked: () => readonly string[];
    readonly news: (seen: readonly string[]) => boolean;
    /** Called in a line's setup: it is in the dock for as long as `entry` gives one and the line is mounted. */
    readonly stand: (entry: () => DockEntry | undefined) => void;
    /** The other strips over the composer, and the press that brings the dock back in front of one of them. */
    readonly strips: ShallowRef<{ readonly marks: readonly StripMark[]; readonly bring: () => void } | undefined>;
    /** The message box under it, which the pane hands in; none where nothing is typed there. */
    readonly box: ShallowRef<DockBox | undefined>;
}

// What the reader did with each chat's dock, for this window's life: switching tabs and back keeps it as they left it.
const keptOf = reactive(new Map<string, DockKept>());

const DOCK: InjectionKey<Dock> = Symbol(`chat-dock`);

export const createDock = (conversationId: () => string): Dock => {
    // Keyed by the line rather than its seat: one that takes over a seat from another mounts before that one is gone.
    const entries = shallowReactive(new Map<symbol, DockEntry>());
    const lines = computed(() => {
        const all = [...entries.values()];
        return DOCK_SEATS.flatMap((seat) => all.findLast((entry) => entry.seat === seat) ?? []);
    });
    const kept = computed(() => keptOf.get(conversationId()));
    const shown = computed(() => standingLine(lines.value, kept.value));
    const strips: Dock["strips"] = shallowRef();
    const box: Dock["box"] = shallowRef();
    return {
        lines,
        shown,
        several: computed(() => lines.value.length + (strips.value?.marks.length ?? 0) > 1),
        pick: (seat) => {
            keptOf.set(conversationId(), { seat, seen: askedIn(lines.value) });
            strips.value?.bring();
        },
        asked: () => askedIn(lines.value),
        news: (seen) => unseenIn(lines.value, seen),
        stand: (entry) => {
            const own = Symbol(`line`);
            watch(entry, (now) => void (now === undefined ? entries.delete(own) : entries.set(own, now)), { immediate: true, flush: `sync` });
            onScopeDispose(() => void entries.delete(own));
        },
        strips,
        box,
    };
};

/** One pane's dock, for the lines in it, the strips beside it and the composer under it. */
export const provideDock = (conversationId: () => string): Dock => {
    const dock = createDock(conversationId);
    provide(DOCK, dock);
    return dock;
};

/** The pane's dock; a line drawn where there is none simply stands. */
export const useDock = (): Dock | undefined => inject(DOCK, undefined);
