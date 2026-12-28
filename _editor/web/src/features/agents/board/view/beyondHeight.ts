import { toAppPx, toScreenPx, uiLength } from "../../../../workbench/window/uiScale";
import { definePreference } from "@intentic/ui/preference";
import { computed, onScopeDispose, ref, type Ref, watch } from "vue";

// HOW TALL THE OFF-BOARD LIST STANDS (BeyondResults.vue), sized by its top edge as the docked terminal is
// (features/terminal/panel/usePanelHeight.ts): remembered, held between a floor and a share of the board, and folded into
// its bar once dragged under half that floor. Until it is sized it is as tall as what it found, up to `FIT_SHARE`.
// Kept in app pixels (appPixels.ts).

/** The bar it folds into (BeyondResults `BAR`, h-8 at the first text size). */
export const BAR_PX = 32;
export const MIN_BEYOND_PX = 112;
/** Dragged lower than this, it folds. */
export const FOLD_BELOW_PX = MIN_BEYOND_PX / 2;
/** The most of the board it takes: by itself, and by hand. */
export const FIT_SHARE = 0.6;
export const MAX_SHARE = 0.8;

const floored = (px: number): number => Math.round(Math.max(MIN_BEYOND_PX, px));

// Not clamped to the board on reading, which would have a short window lower a tall one's.
const sized = definePreference<number | undefined>({
    key: `ui-agents-beyond-height`,
    read: (raw) => {
        const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
        return Number.isFinite(parsed) ? floored(parsed) : undefined;
    },
    write: (px) => (px === undefined ? null : String(px)),
});

export interface BeyondHeightHost {
    readonly panel: Readonly<Ref<HTMLElement | null>>;
    /** Docked at the board's foot, not standing in the lanes' place or running on in a phone's page. */
    readonly docked: () => boolean;
    readonly open: () => boolean;
    /** Asked only for the other of the two. */
    readonly setOpen: (open: boolean) => void;
}

export const useBeyondHeight = ({ panel, docked, open, setOpen }: BeyondHeightHost) => {
    // Screen pixels: the board it stands in, and itself as drawn.
    const room = ref(globalThis.innerHeight);
    const stands = ref(0);
    const measured = new ResizeObserver(() => {
        room.value = panel.value?.parentElement?.clientHeight ?? room.value;
        stands.value = panel.value?.offsetHeight ?? stands.value;
    });
    watch(
        () => (docked() ? panel.value : null),
        (el) => {
            measured.disconnect();
            if (el !== null) {
                measured.observe(el);
                if (el.parentElement !== null) {
                    measured.observe(el.parentElement);
                }
            }
        },
        { immediate: true, flush: `post` },
    );
    onScopeDispose(() => measured.disconnect());

    const min = computed(() => toScreenPx(BAR_PX));
    const max = computed(() => Math.max(toScreenPx(MIN_BEYOND_PX), Math.round(room.value * MAX_SHARE)));
    const seam = computed<number>({
        get: () => {
            if (!open()) {
                return min.value;
            }
            return sized.value === undefined ? stands.value : Math.min(toScreenPx(sized.value), max.value);
        },
        set: (px) => {
            const opens = toAppPx(px) >= FOLD_BELOW_PX;
            if (opens) {
                sized.value = floored(toAppPx(px));
            }
            if (opens !== open()) {
                setOpen(opens);
            }
        },
    });
    // Back to as tall as what it found.
    const reset = (): void => {
        sized.value = undefined;
        if (!open()) {
            setOpen(true);
        }
    };
    const style = computed(() => {
        if (!docked() || !open()) {
            return undefined;
        }
        return sized.value === undefined
            ? { maxHeight: `${FIT_SHARE * 100}%` }
            : { height: uiLength(sized.value), maxHeight: `${MAX_SHARE * 100}%` };
    });
    /** The most of it that can be in sight at once, in screen pixels. */
    const inSight = (): number => globalThis.innerHeight * (docked() ? (sized.value === undefined ? FIT_SHARE : MAX_SHARE) : 1);
    return { seam, min, max, reset, style, inSight };
};
