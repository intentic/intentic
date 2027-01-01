import { type Ref, shallowRef } from "vue";

// WHAT A STRIP KEEPS WHILE THE POINTER THAT CLOSED A TAB IS STILL ON IT: the tabs are as wide as they were, and what stood before the
// closed one stays where it is, so the × of the next comes under the pointer and a few are closed by pressing in one place. They
// take the room that is free once the pointer has left, or another tab opens.

export interface Kept {
    /** How wide each tab is at most. */
    readonly widths: ReadonlyMap<string, number>;
    /** How much further than its last tab the strip can be scrolled: without it, one scrolled to its end would come back by as
     *  much as was closed. */
    readonly room: number;
}

/** A strip as it stands while a tab on it is about to go. */
export interface Closing {
    /** Of the tabs that stay and have a width to give. */
    readonly widths: ReadonlyMap<string, number>;
    /** How wide the one is that goes, and whether it is the last. */
    readonly lost: number;
    readonly last: boolean;
    readonly scroll: { readonly at: number; readonly shown: number; readonly all: number };
}

/** What is kept from now on, after what was `before`. Pure. */
export const keptAfter = ({ widths, lost, last, scroll }: Closing, before?: Kept): Kept => {
    const all = [...widths.values()].reduce((sum, width) => sum + width, 0);
    // Nothing comes after the last one: those before it share its room, and the × at the strip's end stays there.
    const grow = last && all > 0 ? 1 + lost / all : 1;
    const ends = scroll.all - (before?.room ?? 0) - lost;
    return {
        widths: new Map([...widths].map(([id, width]) => [id, width * grow])),
        room: last || scroll.at === 0 ? 0 : Math.max(0, scroll.at + scroll.shown - ends),
    };
};

export interface StripKept {
    readonly kept: Readonly<Ref<Kept | undefined>>;
    /** Tab `id` is asked to close, by a pointer on the strip or not. Its page may still ask whether to leave it. */
    readonly closes: (id: string, byHand: boolean) => void;
    /** The strip has these tabs now, and is not drawn so yet. */
    readonly stands: (ids: readonly string[]) => void;
    readonly letGo: () => void;
}

export const useStripKept = (first: readonly string[], closing: (gone: string, last: boolean) => Closing): StripKept => {
    const kept = shallowRef<Kept>();
    let stood = first;
    let byHand: string | undefined;
    const letGo = (): void => {
        kept.value = undefined;
    };
    return {
        kept,
        closes: (id, isByHand) => {
            byHand = isByHand ? id : undefined;
        },
        stands: (ids) => {
            const gone = byHand !== undefined && stood.includes(byHand) && !ids.includes(byHand) ? byHand : undefined;
            if (ids.some((id) => !stood.includes(id))) {
                letGo();
            } else if (gone !== undefined) {
                kept.value = keptAfter(closing(gone, stood.at(-1) === gone), kept.value);
                byHand = undefined;
            }
            stood = ids;
        },
        letGo,
    };
};
