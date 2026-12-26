import { holdTooltips } from "@intentic/ui";
import { computed, type ComputedRef, inject, type InjectionKey, onScopeDispose, provide, shallowReactive, watch } from "vue";

/* THE BAR'S PANELS, AS ONE (2026-12-07, the owner: with the sound's panel up, the pointer on the network sign drew the
   sign's hint under the panel, and one panel could rise beside another). The bar's right end opens the
   account's menu, the clock's inbox and a panel for each sign, all of this page's (AnchoredOverlay), but for an app from
   before, which draws a sign's in a window of its own over the page (osShell.ts `openOsPanel`). Together they answer the reader as a desktop's top bar does (GNOME Shell's,
   a Mac's menu bar):
   - ONE AT A TIME. A panel that comes up puts away whichever was up, however either came (a press, the keyboard).
   - THE POINTER MOVES A PRESSED ONE. While a panel the reader pressed open is up, the pointer arriving on another panel's
     mark opens that one in its place, at once: the mark last pointed at is the panel shown, and nothing stacks. A press
     on the mark whose panel is up puts it away, as before. A panel the pointer raised by resting (the account's) moves
     nothing: a hand passing on from it raises nothing either.
   - HINTS ARE QUIET WHILE ONE IS UP, on the whole page but the panel itself (lib/tooltip.ts `holdTooltips`): the panel is
     what the reader asked for, a hint would cover it, and one hung over the page in a window of the app's has any hint
     the page draws there under it. */

/** One panel the bar opens, as the bar asks after it. */
export interface BarPanel {
    /** Up now, or on its way, however it was raised. */
    readonly up: () => boolean;
    /** Up because the reader pressed it open (or opened it with the keys): the pointer then moves it between marks. */
    readonly pressed: () => boolean;
    /** One of the signs' panels, which are one overlay between them: asked for, one takes the place of another by itself. */
    readonly swaps?: boolean;
    /** Opens it as a press on `trigger`, its mark, would, and keeps it up until it is put away. */
    readonly show: (trigger: HTMLElement) => void;
    readonly hide: () => void;
    /** Its own surface, where hints still show; none for one the app draws. */
    readonly surface?: () => HTMLElement | null | undefined;
}

/** What the bar knows of a panel at one moment. */
export interface PanelState {
    readonly id: string;
    readonly up: boolean;
    readonly pressed: boolean;
    readonly swaps: boolean;
}

/** One pointer arrival's effect: the panel up put away (none between two that swap by themselves), and the arrived-on one opened. */
export interface PanelMove {
    readonly hide: string | undefined;
    readonly show: string;
}

/** What the pointer arriving on `id`'s mark does: nothing unless another panel is up and was pressed open; else that one
 *  goes and this one comes, in one ask between two that swap by themselves. Pure. */
export const arrivalOf = (panels: readonly PanelState[], id: string): PanelMove | undefined => {
    const up = panels.find((panel) => panel.up);
    const arrived = panels.find((panel) => panel.id === id);
    if (up === undefined || arrived === undefined || up.id === id || !up.pressed) {
        return undefined;
    }
    return { hide: up.swaps && arrived.swaps ? undefined : up.id, show: id };
};

/** The panels to put away when `now` are up after `before` were: every older one, once a new one has come. Pure. */
export const supersededOf = (before: readonly string[], now: readonly string[]): string[] => {
    const arrived = now.filter((id) => !before.includes(id));
    return arrived.length === 0 ? [] : now.filter((id) => !arrived.includes(id));
};

// A mouse at rest over the mark, not a finger (whose tap would open the panel only for its click to put it away again)
// and not a drag carried across.
const isHover = (event: PointerEvent): boolean => event.pointerType === `mouse` && event.buttons === 0;

export interface OsBarPanels {
    /** The panel up now, if any. */
    readonly up: ComputedRef<string | undefined>;
    /** Joins `panel` to the bar as `id`, until the returned leave is called. */
    readonly add: (id: string, panel: BarPanel) => () => void;
    /** Bound on a panel's mark: the pointer arrived there. */
    readonly arrive: (id: string, event: PointerEvent) => void;
}

const OS_BAR_PANELS: InjectionKey<OsBarPanels> = Symbol(`os-bar-panels`);

/** The bar's panels, for the bar (OsBar.vue) and what it holds, for as long as the calling scope lives. */
export function provideOsBarPanels(): OsBarPanels {
    const panels = shallowReactive(new Map<string, BarPanel>());
    const states = (): PanelState[] =>
        [...panels].map(([id, panel]) => ({ id, up: panel.up(), pressed: panel.pressed(), swaps: panel.swaps === true }));
    const upIds = computed(() => states().filter((state) => state.up).map((state) => state.id));
    const up = computed(() => upIds.value[0]);

    watch(upIds, (now, before) => {
        for (const id of supersededOf(before, now)) {
            panels.get(id)?.hide();
        }
    });

    let release: (() => void) | undefined;
    watch(
        up,
        (id) => {
            release?.();
            release = id === undefined ? undefined : holdTooltips(() => panels.get(id)?.surface?.());
        },
        { immediate: true },
    );
    onScopeDispose(() => release?.());

    const bar: OsBarPanels = {
        up,
        add: (id, panel) => {
            panels.set(id, panel);
            return () => {
                if (panels.get(id) === panel) {
                    panels.delete(id);
                }
            };
        },
        arrive: (id, event) => {
            if (!isHover(event) || !(event.currentTarget instanceof HTMLElement)) {
                return;
            }
            const move = arrivalOf(states(), id);
            if (move === undefined) {
                return;
            }
            if (move.hide !== undefined) {
                panels.get(move.hide)?.hide();
            }
            panels.get(move.show)?.show(event.currentTarget);
        },
    };
    provide(OS_BAR_PANELS, bar);
    return bar;
}

/** Joins `panel` to the bar it stands in as `id`, for as long as the calling scope lives, and answers what its mark binds
 *  on `pointerenter`; outside the bar (the account's control on the rail), nothing. */
export function joinOsBar(id: string, panel: BarPanel): (event: PointerEvent) => void {
    const bar = inject(OS_BAR_PANELS, undefined);
    if (bar === undefined) {
        return () => {};
    }
    onScopeDispose(bar.add(id, panel));
    return (event) => bar.arrive(id, event);
}
