import { onScopeDispose, readonly, ref, watch, type Ref } from "vue";

// On a phone, back is the dismiss gesture: without this an open sheet is invisible to history and back leaves the
// page instead of closing it. An open overlay holds one history entry; back pops that entry and closes only it.
// The entry carries vue-router's own state shape so the router keeps counting positions across it.

const TICKET = `overlayDismiss`;
let issued = 0;

// The traversal a closing overlay started to give its entry back, until it lands. A pick that closes a sheet navigates
// in the same tick, and a route pushed before this lands would be the entry the traversal steps back from: the pick
// undone within milliseconds. So the router waits for it (overlayBackSettled).
let traversing: Promise<void> | undefined;

// A same-document traversal lands within a frame or two; this only bounds a popstate that never comes.
const TRAVERSAL_MS = 500;

// The traversal being swallowed, if any: it lands as a popstate nobody else may hear.
let swallowing: (() => void) | undefined;

// Steps off this overlay's entry without the router or any other open overlay hearing it: the entry had the page's
// own URL, so for them nothing moved, and hearing it the router would start a navigation of its own that cancels the
// pick's, while an overlay underneath would close too.
//
// THE LISTENER THAT HIDES IT IS ADDED ONCE, AT IMPORT, BEFORE THE ROUTER EXISTS. Listeners on `window` itself run in
// the order they were added, capture or not (Chromium, 2026-10-22: a bubble listener added before a capture one ran
// first), so one added only as the sheet closed ran after vue-router's: the router heard the step back, navigated to
// the page already showing, and that cancelled the push a link in the sheet had just started. The model picker's
// "Connect a model, or manage accounts" did nothing on a phone because of it (a replay, 2026-10-21). The router module
// imports this one, so this listener is in place before createWebHistory adds its own.
const swallow = (event: PopStateEvent): void => {
    if (swallowing === undefined) {
        return;
    }
    event.stopImmediatePropagation();
    swallowing();
};
if (globalThis.window !== undefined) {
    addEventListener(`popstate`, swallow, true);
}

const retreat = (): void => {
    let landed: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
        landed = resolve;
    });
    const finish = (): void => {
        clearTimeout(timer);
        if (swallowing === finish) {
            swallowing = undefined;
        }
        if (traversing === settled) {
            traversing = undefined;
        }
        landed();
    };
    const timer = setTimeout(finish, TRAVERSAL_MS);
    swallowing = finish;
    traversing = settled;
    history.back();
};

/** Resolves once a closing overlay's own back traversal has landed; undefined when none is under way. For a router
 *  guard, so a navigation started by a pick in a sheet is pushed only after the sheet's entry is gone. */
export const overlayBackSettled = (): Promise<void> | undefined => traversing;

// How many overlays hold an entry now. No navigation tells of one, and the Android app asks a page for a step back only
// where it was told there is one (router/nativeHandoff.ts).
const held = ref(0);
export const overlayEntries: Readonly<Ref<number>> = readonly(held);

const closers = new Set<() => void>();
/** Closes every open overlay that back would, the one on top first: the page under them is about to be another. One holding
 *  something that would be lost stays for the router to ask about (leaveAsk.ts). */
export const closeOverlays = (): void => {
    for (const close of [...closers].toReversed()) {
        close();
    }
};

/** @param asks Whether closing it now asks first (leaveAsk.ts): it still stands then, so its entry is taken again. */
export const useBackDismiss = (open: Ref<boolean>, asks: () => boolean = () => false): void => {
    let ticket: number | undefined;
    let claimedPosition: number | undefined;

    const close = (): void => {
        open.value = false;
    };
    const closeUnasked = (): void => {
        if (!asks()) {
            close();
        }
    };

    const release = (): void => {
        removeEventListener(`popstate`, onPop);
        closers.delete(closeUnasked);
        ticket = undefined;
        claimedPosition = undefined;
        held.value -= 1;
    };

    // Whether the entry the page stands on is this overlay's own.
    const standsHere = (): boolean => (history.state as Record<string, unknown> | null)?.[TICKET] === ticket;

    function onPop(): void {
        // Back off an overlay opened over this one lands on this one's entry: that press was the other's to spend.
        if (ticket === undefined || standsHere()) {
            return;
        }
        // Still at or ahead of this one's place: a route stacked above it was left, not this.
        const currentPos = (history.state as Record<string, unknown> | null)?.[`position`];
        if (claimedPosition !== undefined && typeof currentPos === `number` && currentPos >= claimedPosition) {
            return;
        }
        release();
        // Before the question is drawn, whose own entry belongs over this one.
        if (asks()) {
            claim();
        }
        close();
    }

    const claim = (): void => {
        ticket = ++issued;
        const state = (history.state ?? {}) as Record<string, unknown>;
        const position = typeof state[`position`] === `number` ? state[`position`] + 1 : 0;
        claimedPosition = position;
        history.pushState({ ...state, position, [TICKET]: ticket }, ``);
        addEventListener(`popstate`, onPop);
        closers.add(closeUnasked);
        held.value += 1;
    };

    // Closed by a choice rather than by back: the entry is spent here so one back press still goes up a level.
    // Skipped once a navigation has stacked its own entry over ours, which back has to undo first.
    const spend = (): void => {
        const mine = standsHere();
        release();
        if (mine) {
            retreat();
        }
    };

    watch(
        open,
        (isOpen) => {
            if (isOpen && ticket === undefined) {
                claim();
            } else if (!isOpen && ticket !== undefined) {
                spend();
            }
        },
        { immediate: true },
    );

    onScopeDispose(() => {
        if (ticket !== undefined) {
            spend();
        }
    });
};
