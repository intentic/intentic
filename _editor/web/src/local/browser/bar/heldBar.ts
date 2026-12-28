import { onScopeDispose, type Ref, shallowRef, watch } from "vue";
import type { LocalBrowserBarItem, LocalBrowserTab } from "../../../app/environments/localHost";

// WHAT IS ON THE BAR WHILE ITS PAGE LOADS AGAIN. The app takes a page's things off the bar with the page (its browser.rs `hear`),
// since a press would go to nobody, and the page puts them back once it is up. Drawn so, the address ran to the middle of the
// bar and back at every reload. They stand where they were meanwhile, and cannot be pressed.

/** How long after its page is loaded what it had there is waited for. */
const LINGERS_MS = 2000;

export interface HeldBar {
    readonly items: readonly LocalBrowserBarItem[];
    /** Its page is not there to be told. */
    readonly gone: boolean;
}

const NONE: HeldBar = { items: [], gone: false };

/** What `tab` has there. */
export const useHeldBar = (tab: Readonly<Ref<LocalBrowserTab | undefined>>): Readonly<Ref<HeldBar>> => {
    const held = shallowRef<HeldBar>(NONE);
    let of: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (now: HeldBar): void => {
        clearTimeout(timer);
        timer = undefined;
        held.value = now;
    };
    watch(
        tab,
        (now) => {
            const isSame = now !== undefined && now.id === of;
            of = now?.id;
            const items = now?.bar ?? [];
            if (items.length > 0) {
                settle({ items, gone: false });
                return;
            }
            const isAnew = isSame && now.drawn !== undefined && now.crashed !== true && held.value.items.length > 0;
            if (!isAnew || !(now.loading || held.value.gone)) {
                settle(NONE);
                return;
            }
            if (!held.value.gone) {
                held.value = { ...held.value, gone: true };
            }
            if (!now.loading) {
                timer ??= setTimeout(() => settle(NONE), LINGERS_MS);
            }
        },
        { immediate: true },
    );
    onScopeDispose(() => clearTimeout(timer));
    return held;
};
