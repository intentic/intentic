import { inject, nextTick, onScopeDispose, provide, type InjectionKey } from "vue";
import { closeOverlays, overlayBackSettled } from "./useBackDismiss.js";

/* A FORM HOLDING WHAT MAY NOT BE KEPT (a password, a key, a token) ASKS ONCE BEFORE IT IS LEFT, whichever way out was taken.
   Everything else typed into a form is simply kept (useKeptForm.ts). A form draws <LeaveAsk :when="..."> and is asked by:
   the page's router before it goes anywhere else (`mayLeave`), and the dialog or sheet the form stands in before it closes
   by anything but the caller's own doing (`useOverlayLeave`). On a phone the page's Back is asked by the question itself,
   which holds an entry of history while there is something to lose, as an open sheet does (useBackDismiss.ts). */

interface Holder {
    /** Whether leaving now would lose something. */
    readonly holds: () => boolean;
    /** Puts the question on screen; true when they leave all the same. Asked twice, it is the one question. */
    readonly ask: () => Promise<boolean>;
    /** Whether the question is on screen now. */
    readonly asking: () => boolean;
    /** Throws it away unasked, where the question could not be seen. */
    readonly drop: () => void;
    /** The overlay the form stands in, undefined for one in the page. */
    readonly within: symbol | undefined;
}

// allow(module-state): the forms on screen holding something that is kept nowhere
const holders = new Set<Holder>();
const WITHIN: InjectionKey<symbol> = Symbol(`ui.leaveAsk.within`);

const holding = (within: symbol | undefined): Holder | undefined =>
    [...holders].find((holder) => (within === undefined || holder.within === within) && holder.holds());

const askAll = async (first: Holder): Promise<boolean> => {
    // One question each: a second form still holding something is another thing to lose.
    for (let holder: Holder | undefined = first; holder !== undefined; holder = holding(undefined)) {
        if (!(await holder.ask())) {
            return false;
        }
    }
    // A dialog that stayed for its question goes now, before the page under it does.
    closeOverlays();
    await nextTick();
    await overlayBackSettled();
    return true;
};

/** Whether the page may be left: true at once when nothing would be lost, else what its reader answers. */
export const mayLeave = (): true | Promise<boolean> => {
    const holder = holding(undefined);
    return holder === undefined ? true : askAll(holder);
};

/** Lets go of whatever is held, unasked: the page is being swapped for another where nobody would see the question. */
export const leaveUnasked = (): void => {
    for (const holder of holders) {
        if (holder.holds()) {
            holder.drop();
        }
    }
};

export interface OverlayLeave {
    /** Whether a form in the overlay would lose something now, so that closing it asks first. */
    readonly asks: () => boolean;
    /** Whether that question is on screen now. */
    readonly asking: () => boolean;
    /** Closes at once when nothing would be lost, else once its reader says so. */
    readonly leave: (close: () => void) => void;
}

/** For the box a form can stand in: what is drawn inside it asks through it. */
export const useOverlayLeave = (): OverlayLeave => {
    const within = Symbol(`overlay`);
    provide(WITHIN, within);
    const asks = (): boolean => holding(within) !== undefined;
    return {
        asks,
        asking: () => holding(within)?.asking() === true,
        leave: (close) => {
            const holder = holding(within);
            if (holder === undefined) {
                close();
                return;
            }
            void holder.ask().then((leaving) => {
                if (leaving) {
                    close();
                }
            });
        },
    };
};

/** <LeaveAsk>'s own: takes its place among what is asked for as long as it is drawn, and says whether it stands in a page. */
export const useLeaveHolder = (holder: Omit<Holder, `within`>): boolean => {
    const own: Holder = { ...holder, within: inject(WITHIN, undefined) };
    holders.add(own);
    onScopeDispose(() => holders.delete(own));
    return own.within === undefined;
};

// allow(module-state): the app's one way of stepping back, which the kit has no router to take
let stepBack = (): void => globalThis.history.back();

/** Hands the kit the app's own step back, taken once a reader said they leave; the app's to call, once. */
export const leaveBackWith = (step: () => void): void => {
    stepBack = step;
};
export const takeStepBack = (): void => stepBack();
