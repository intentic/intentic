import "@intentic/testing/dom";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { effectScope, ref } from "vue";
import { toScreenPx } from "../../../../../workbench/window/uiScale";
import { BAR_PX, FOLD_BELOW_PX, MIN_BEYOND_PX, useBeyondHeight } from "../beyondHeight";

// Pins what the off-board list's top edge does: sizes it, remembers it, folds it into its bar and draws it back out.

const KEY = `ui-agents-beyond-height`;

const listed = (docked = true) => {
    const open = ref(true);
    const height = effectScope().run(() =>
        useBeyondHeight({ panel: ref(null), docked: () => docked, open: () => open.value, setOpen: (now) => (open.value = now) }),
    )!;
    return { open, height };
};

afterEach(() => {
    receivePreferenceChange({ key: KEY, raw: null });
    localStorage.clear();
});

describe(`the off-board list's height`, () => {
    it(`fits what it found until it is sized, then keeps the size it was given`, () => {
        const { height } = listed();
        expect(height.style.value).toEqual({ maxHeight: `60%` });
        height.seam.value = toScreenPx(300);
        expect(height.style.value).toEqual({ height: `calc(300px * var(--ui-scale))`, maxHeight: `80%` });
        expect([height.seam.value, localStorage.getItem(KEY)]).toEqual([toScreenPx(300), `300`]);
    });

    it(`stops at its floor, and folds under half of it with its height kept`, () => {
        const { open, height } = listed();
        height.seam.value = toScreenPx(FOLD_BELOW_PX + 1);
        expect([open.value, height.seam.value]).toEqual([true, toScreenPx(MIN_BEYOND_PX)]);
        height.seam.value = toScreenPx(300);
        height.seam.value = toScreenPx(FOLD_BELOW_PX - 2);
        expect([open.value, height.seam.value, height.style.value]).toEqual([false, toScreenPx(BAR_PX), undefined]);
        open.value = true;
        expect(height.seam.value).toBe(toScreenPx(300));
    });

    it(`is drawn back out of its bar`, () => {
        const { open, height } = listed();
        open.value = false;
        height.seam.value = toScreenPx(200);
        expect([open.value, height.seam.value]).toEqual([true, toScreenPx(200)]);
    });

    it(`goes back to fitting on a reset`, () => {
        const { height } = listed();
        height.seam.value = toScreenPx(300);
        height.reset();
        expect([height.style.value, localStorage.getItem(KEY)]).toEqual([{ maxHeight: `60%` }, null]);
    });

    it(`takes no height where it is not docked`, () => {
        receivePreferenceChange({ key: KEY, raw: `300` });
        expect(listed(false).height.style.value).toBeUndefined();
    });
});
