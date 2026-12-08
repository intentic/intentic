import { computed, type Ref } from "vue";
import { numberPreference } from "@intentic/ui/preference";

// The docked panel's height, remembered per surface and clamped between a floor and about 80% of the viewport. Dragged
// past half its floor, the panel tucks into its bookmark on the window's bottom edge (models/terminal/useTerminalPanel.ts
// `terminalTucked`), the way the side chat folds into its own: drawn back out within the same drag, it comes back at the
// height the pointer let go at. The toolbar's chevron still hides the panel outright. It is the one dimension kept in
// screen pixels (it is compared with innerHeight, and the terminal paints from a number), so nothing here converts units.

export const DEFAULT_HEIGHT = 240;
export const MIN_HEIGHT = 96;
// Dragged lower than this, the panel tucks away: the same half-a-floor the side panel's columns fold at (sideLayout.ts).
export const TUCK_BELOW_PX = MIN_HEIGHT / 2;

// The cap, as a share of the viewport.
const MAX_SHARE = 0.8;

const clampHeight = (px: number): number => Math.round(Math.max(MIN_HEIGHT, Math.min(px, window.innerHeight * MAX_SHARE)));

/** The panel's fold, for a surface that has one (the docked panel); without it the seam stops at the floor. */
export interface PanelFold {
    readonly tucked: Readonly<Ref<boolean>>;
    readonly setTucked: (tucked: boolean) => void;
}

// A preference, so a height dragged in one window is the height a popped-out one opens at too.
export const usePanelHeight = (storageKey: string, fold?: PanelFold) => {
    const height = numberPreference(`ui-${storageKey}-terminal-height`, clampHeight, () => DEFAULT_HEIGHT);
    // What the seam drags: clamped, then remembered. Tucked, the seam reads 0, so a drag that starts there grows from the
    // edge; the height the panel tucked at is kept, and is the one it comes back at.
    const seamHeight = computed<number>({
        get: () => (fold?.tucked.value === true ? 0 : height.value),
        set: (px) => {
            if (fold !== undefined && px < TUCK_BELOW_PX) {
                fold.setTucked(true);
                return;
            }
            fold?.setTucked(false);
            height.value = clampHeight(px);
        },
    });
    // How low the seam goes: to the edge where the panel can tuck, else its floor.
    const minHeight = fold === undefined ? MIN_HEIGHT : 0;
    // The cap as the seam first reads it.
    const maxHeight = computed(() => Math.round(window.innerHeight * MAX_SHARE));
    return { height, seamHeight, minHeight, maxHeight };
};
