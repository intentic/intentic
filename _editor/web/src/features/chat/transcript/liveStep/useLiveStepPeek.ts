import { useDevice, useHoverIntent } from "@intentic/ui";
import { computed, inject, type InjectionKey, nextTick, provide, ref, type Ref, shallowRef, watch, type WritableComputedRef } from "vue";
import type { LiveStep } from "./liveStep";

// THE CARD THAT SHOWS A LIVE STEP WHOLE, one per chat column. It belongs to the column and not to the status line it
// hangs off, since that line is mounted again whenever the turn it stands under changes (a message said into the run
// opens the next one): a card the line owned closed under its reader. The line in place says where it stands (`stand`), and the card moves from one to the next.
//
// A pointer resting on the line raises it, a press keeps it, and it holds the step it was raised on however many the
// agent takes meanwhile. Leaving both, Escape, a press elsewhere or the turn's end closes it.

export interface LiveStepPeek {
    readonly open: WritableComputedRef<boolean>;
    /** The status line on the page now. */
    readonly anchor: Readonly<Ref<HTMLElement | undefined>>;
    /** The step the card shows. */
    readonly held: Readonly<Ref<LiveStep | undefined>>;
    /** A status line is on the page; the answer takes it off again. */
    readonly stand: (line: HTMLElement) => () => void;
    /** The pointer arrived on the line, by its own move or because the line was drawn under it. */
    readonly arrive: () => void;
    /** The pointer moved on the line; `read` is asked once it rests, for the step then, or undefined with nothing to add. */
    readonly point: (read: () => LiveStep | undefined) => void;
    /** The pointer left the line. */
    readonly leave: () => void;
    /** The line was pressed: keeps the card up, or closes one already kept. */
    readonly press: (step: LiveStep) => void;
    /** The pointer is on the card. */
    readonly enterCard: () => void;
    readonly leaveCard: () => void;
    /** The card's words were pressed: a selection may be dragged off its edge. */
    readonly keep: () => void;
}

// `Symbol.for`: survives a hot reload of this module (chatToolSurface.ts has the reason).
const LIVE_STEP_PEEK: InjectionKey<LiveStepPeek> = Symbol.for(`intentic.live-step-peek`);

/** The column's card, or undefined where there is none to raise (a line drawn outside a pane). */
export const useLiveStepPeek = (): LiveStepPeek | undefined => inject(LIVE_STEP_PEEK, undefined);

// While the card is up its Escape closes it and nothing else: the composer's stops the turn. Capture, on the line's own
// document, so it is heard first (FileRefPeek does the same).
const escapeCloses = (shownIn: () => Document | undefined, close: () => void): void => {
    const onKeydown = (event: KeyboardEvent): void => {
        if (event.key === `Escape`) {
            event.stopPropagation();
            close();
        }
    };
    watch(shownIn, (doc, _previous, onCleanup) => {
        if (doc === undefined) {
            return;
        }
        doc.addEventListener(`keydown`, onKeydown, true);
        onCleanup(() => doc.removeEventListener(`keydown`, onKeydown, true));
    });
};

/** Gives the column its card. `subject` is the conversation it shows: another one's step is not this one's. */
export const provideLiveStepPeek = (subject: () => string): LiveStepPeek => {
    const { mobile } = useDevice();
    // The close grace carries the pointer over the gap between the line and the card.
    const hover = useHoverIntent({ open: 300, close: 200 });
    const anchor = shallowRef<HTMLElement>();
    const held = shallowRef<LiveStep>();
    const pinned = ref(false);
    let inCard = false;
    // Closed under a pointer still on the line, which has to leave and come back to raise it again.
    let dismissed = false;

    const close = (): void => {
        pinned.value = false;
        inCard = false;
        dismissed = true;
        hover.hide();
    };
    const open = computed({
        get: () => held.value !== undefined && (pinned.value || hover.shown.value),
        set: (value: boolean) => {
            if (!value) {
                close();
            }
        },
    });

    const peek: LiveStepPeek = {
        open,
        anchor,
        held,
        stand: (line) => {
            anchor.value = line;
            return () => {
                // The next row's line stands by the end of this update, and the card goes straight to it.
                void nextTick(() => {
                    if (anchor.value === line) {
                        anchor.value = undefined;
                        close();
                    }
                });
                // A line taken off the page never says the pointer left it.
                if (!inCard) {
                    hover.leave();
                }
            };
        },
        arrive: () => {
            dismissed = false;
            if (open.value) {
                hover.cancel();
            }
        },
        point: (read) => {
            if (open.value) {
                hover.cancel();
            } else if (!dismissed && !mobile.value) {
                hover.enter(() => {
                    held.value = read();
                });
            }
        },
        leave: () => hover.leave(),
        press: (step) => {
            if (pinned.value) {
                close();
                return;
            }
            if (!open.value) {
                held.value = step;
            }
            hover.cancel();
            pinned.value = true;
        },
        enterCard: () => {
            inCard = true;
            hover.cancel();
        },
        leaveCard: () => {
            inCard = false;
            hover.leave();
        },
        keep: () => {
            pinned.value = true;
        },
    };
    watch(subject, close);

    escapeCloses(() => (open.value ? anchor.value?.ownerDocument : undefined), close);

    provide(LIVE_STEP_PEEK, peek);
    return peek;
};
