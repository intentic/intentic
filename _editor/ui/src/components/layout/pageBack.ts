import { computed, inject, onScopeDispose, provide, watch, type ComputedRef, type InjectionKey } from "vue";

// Published by the shell, worn by <PageHeader>: the way out of a full-screen view on a phone (desktop keeps its rail on
// screen). Provided, not a prop, since only the shell knows whether there's history behind a route, and a header can
// sit far below it. Crosses as a resolved label + function, since the kit cannot import the router.

export interface PageBack {
    /** The control's accessible name — the shell names the destination where it knows it ("Back to Menu"). */
    readonly label: string;
    readonly go: () => void;
}

const PAGE_BACK: InjectionKey<ComputedRef<PageBack | undefined>> = Symbol(`ui.page.back`);

export const providePageBack = (back: ComputedRef<PageBack | undefined>): void => provide(PAGE_BACK, back);

/** Undefined everywhere the shell has not published one: every desktop surface, and every mobile tab root. */
export function usePageBack(): ComputedRef<PageBack | undefined> {
    return inject(
        PAGE_BACK,
        computed(() => undefined),
    );
}

// THE HOST'S OWN BAR. Inside the Android app a page opened from its menu or over a conversation stands under a bar the
// app draws, with a way back and a name on it. A head under that bar said the page's name a second time, a line lower,
// and spent a row of the screen on it. The host publishes the bar, the page's head hands it the name, and draws only
// what the bar has not: its controls and what it says about itself.
export interface PageBar {
    /** Whether the host draws its bar over the page now. */
    readonly up: ComputedRef<boolean>;
    /** Offers a head's name for the bar; the first head still offering names it. */
    readonly offer: (name: () => string) => { readonly held: ComputedRef<boolean>; readonly withdraw: () => void };
    /** Takes the host's bar down for a screen that is a bar of its own; what it returns puts it up again. */
    readonly own: () => () => void;
}

const PAGE_BAR: InjectionKey<PageBar> = Symbol(`ui.page.bar`);

export const providePageBar = (bar: PageBar): void => provide(PAGE_BAR, bar);

/** Whether the host draws its bar over the page, for a page that lays itself out for the row the bar spares it. */
export const usePageBarUp = (): ComputedRef<boolean> => inject(PAGE_BAR, undefined)?.up ?? computed(() => false);

/** Offers `name` to the host's bar while this scope lives: whether the bar wears it, and whether there is a bar at all. */
export function usePageBar(name: () => string): { readonly named: ComputedRef<boolean>; readonly up: ComputedRef<boolean> } {
    const bar = inject(PAGE_BAR, undefined);
    if (bar === undefined) {
        const none = computed(() => false);
        return { named: none, up: none };
    }
    const { held, withdraw } = bar.offer(name);
    onScopeDispose(withdraw);
    return { named: computed(() => bar.up.value && held.value), up: bar.up };
}

/** A screen that heads itself whole, its name and its way out in one row (an editor, an open file, a run): the host's bar
 *  goes while this scope lives and `shown` says so. `bar` names one for a screen drawn outside the page it stands over. */
export function useOwnPageBar(shown: () => boolean = () => true, bar: PageBar | undefined = inject(PAGE_BAR, undefined)): void {
    if (bar === undefined) {
        return;
    }
    let putBack: (() => void) | undefined;
    const fold = (): void => {
        putBack?.();
        putBack = undefined;
    };
    watch(
        shown,
        (now) => {
            fold();
            putBack = now ? bar.own() : undefined;
        },
        { immediate: true, flush: `sync` },
    );
    onScopeDispose(fold);
}
