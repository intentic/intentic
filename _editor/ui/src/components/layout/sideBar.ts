import { computed, inject, type InjectionKey, type Ref } from "vue";

// A SIDE TAB'S OWN TOOLS RIDE THE SIDE PANEL'S ONE BAR. The panel's strip names what is open beside and holds the panel's
// own presses; a body with a toolbar of its own (a computer's screen, a file's chips, a CI run's graph) hangs it in that
// same bar, after the tabs, instead of drawing a second bar under the strip, as the Workspace's file tabs carry the open
// file's controls (viewerChrome.ts). The panel draws one seat per tab and shows the seat of the tab on screen
// (SidePanel.vue), and hands each body its seat through SIDE_BAR_SEAT; a body teleports into it, an extension's through
// <SideBarTools>.

// `Symbol.for`, so a hot reload of this module hands a body the key its panel provided.
export const SIDE_BAR_SEAT: InjectionKey<Readonly<Ref<string>>> = Symbol.for(`intentic.side.barSeat`);

/** The seat's element id, from its tab's own element id. */
export const sideBarSeatId = (tabDomId: string): string => `${tabDomId}-tools`;

/**
 * The selector a body's Teleport targets to put its toolbar in the side panel's bar; undefined outside the side panel
 * (a computer's screen on its own page or in a window of its own), where the body draws its toolbar itself.
 */
export const useSideBarSeat = (): Readonly<Ref<string | undefined>> => {
    const seat = inject(SIDE_BAR_SEAT, undefined);
    return computed(() => (seat === undefined ? undefined : `#${seat.value}`));
};
