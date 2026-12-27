import type { IconName } from "@intentic/ui";
import {
    computed,
    type ComputedRef,
    type InjectionKey,
    inject,
    onScopeDispose,
    provide,
    reactive,
    type Ref,
    ref,
    shallowReactive,
    type ShallowRef,
    shallowRef,
    watch,
} from "vue";

// ONE LINE OVER THE COMPOSER, THE REST AS ICONS ON IT. Every panel over the message box is a line of the dock, and until
// 2026-12-27 the lines stood one over the other: five questions, a land and a server left running took 473px of a 572px
// pane, and the reply that asked was gone behind them. Now the most pressing one stands, whole, and the others are a row of
// small icons at its end; a press on one stands it instead, and the dock is one line tall whatever is in it.
//
// WHO STANDS is decided here for all of them. Each line says which seat it has and what it is about; the seat's place in
// the order below decides, until the reader picks another, or folds the dock down to its icons. Either holds until
// something more pressing that they have not seen arrives: that is the next step there is, so it comes up by itself.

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

/** How the message box answers the line that stands: what an empty box invites, and what the words typed in it do. */
export interface DockWords {
    readonly placeholder: string;
    /** What sending does, for the send button's hover. */
    readonly hint: string;
    /** What the words are about, where that is not the line's own label: what they are stays the same while the line under them moves on. */
    readonly about?: string;
    readonly take: (words: string) => void;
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
    /** Only a line whose answer may be the reader's own words. */
    readonly words?: DockWords | undefined;
}

/** What the reader did with the dock last: the line they brought up, or none where they folded it; and what they had seen by then. */
export interface DockKept {
    readonly seat: DockSeat | undefined;
    readonly seen: readonly string[];
}

const ASKING: ReadonlySet<DockTone> = new Set([`ask`, `warning`, `danger`]);
const askedIn = (lines: readonly DockEntry[]): readonly string[] => lines.filter(({ tone }) => ASKING.has(tone)).flatMap(({ about }) => about);
const unseenIn = (lines: readonly DockEntry[], seen: readonly string[]): boolean => askedIn(lines).some((key) => !seen.includes(key));

/** The line that stands, of `lines` in their order; undefined while the dock is folded to its icons, or empty. */
export const standingLine = (lines: readonly DockEntry[], kept: DockKept | undefined): DockEntry | undefined => {
    if (kept === undefined) {
        return lines[0];
    }
    if (kept.seat === undefined) {
        return unseenIn(lines, kept.seen) ? lines[0] : undefined;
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
    /** Folded to its icons: there are lines, and none stands. */
    readonly folded: ComputedRef<boolean>;
    /** Stands this seat's line, now if it is there and as soon as it is if not. */
    readonly pick: (seat: DockSeat) => void;
    readonly fold: () => void;
    /** Everything the lines ask now, and whether they ask something not among `seen`. */
    readonly asked: () => readonly string[];
    readonly news: (seen: readonly string[]) => boolean;
    /** Called in a line's setup: it is in the dock for as long as `entry` gives one and the line is mounted. */
    readonly stand: (entry: () => DockEntry | undefined) => void;
    /** The other strips over the composer, and the press that brings the dock back in front of one of them. */
    readonly strips: ShallowRef<{ readonly marks: readonly StripMark[]; readonly bring: () => void } | undefined>;
    /** The seat whose line the words in the box are typed to (dockAnswer.ts), and the press that makes them a message instead. */
    readonly typing: Ref<DockSeat | undefined>;
    readonly letGo: ShallowRef<() => void>;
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
    const keep = (seat: DockSeat | undefined): void => void keptOf.set(conversationId(), { seat, seen: askedIn(lines.value) });
    return {
        lines,
        shown,
        several: computed(() => lines.value.length + (strips.value?.marks.length ?? 0) > 1),
        folded: computed(() => shown.value === undefined && lines.value.length > 0),
        pick: (seat) => {
            keep(seat);
            strips.value?.bring();
        },
        fold: () => keep(undefined),
        asked: () => askedIn(lines.value),
        news: (seen) => unseenIn(lines.value, seen),
        stand: (entry) => {
            const own = Symbol(`line`);
            watch(entry, (now) => void (now === undefined ? entries.delete(own) : entries.set(own, now)), { immediate: true, flush: `sync` });
            onScopeDispose(() => void entries.delete(own));
        },
        strips,
        typing: ref(),
        letGo: shallowRef(() => undefined),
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
