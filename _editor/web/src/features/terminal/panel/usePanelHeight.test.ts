import "@intentic/testing/dom";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { ref } from "vue";
import { DEFAULT_HEIGHT, MIN_HEIGHT, TUCK_BELOW_PX, usePanelHeight } from "./usePanelHeight";

// Pins the panel's height: the default until one is remembered, a remembered one clamped to the floor and to 80% of
// the viewport, and what the seam drags clamped the same way and remembered per surface.

afterEach(() => {
    localStorage.clear();
});

describe(`the panel's height`, () => {
    it(`starts at the default until one is remembered`, () => {
        expect(usePanelHeight(`dock`).height.value).toBe(DEFAULT_HEIGHT);
    });

    it(`reads a remembered height back, clamped to the floor and the viewport's share`, () => {
        localStorage.setItem(`ui-dock-terminal-height`, `40`);
        expect(usePanelHeight(`dock`).height.value).toBe(MIN_HEIGHT);
        localStorage.setItem(`ui-dock-terminal-height`, String(window.innerHeight * 2));
        expect(usePanelHeight(`dock`).height.value).toBe(Math.round(window.innerHeight * 0.8));
    });

    it(`remembers what the seam drags, per surface`, () => {
        const panel = usePanelHeight(`dock`);
        panel.seamHeight.value = 300.4;
        expect([panel.height.value, localStorage.getItem(`ui-dock-terminal-height`), localStorage.getItem(`ui-float-terminal-height`)]).toEqual([
            300,
            `300`,
            null,
        ]);
        expect(panel.maxHeight.value).toBe(Math.round(window.innerHeight * 0.8));
    });

    // It was written straight to storage, so a popped-out window kept the height it opened with.
    it(`follows a height dragged in another window`, () => {
        const panel = usePanelHeight(`dock`);
        receivePreferenceChange({ key: `ui-dock-terminal-height`, raw: `180` });
        expect(panel.height.value).toBe(180);
    });

    // Dragged past half its floor, the docked panel tucks into its bookmark (TerminalBookmark.vue), as the side chat does.
    describe(`with a fold`, () => {
        const folding = () => {
            const tucked = ref(false);
            const panel = usePanelHeight(`dock`, { tucked, setTucked: (now) => (tucked.value = now) });
            return { tucked, panel };
        };

        it(`tucks past half its floor, keeping the height it comes back at`, () => {
            const { tucked, panel } = folding();
            panel.seamHeight.value = 300;
            panel.seamHeight.value = TUCK_BELOW_PX - 1;
            expect([tucked.value, panel.height.value, panel.seamHeight.value, panel.minHeight]).toEqual([true, 300, 0, 0]);
        });

        it(`comes back out when the same drag goes back up, held at its floor until it is past it`, () => {
            const { tucked, panel } = folding();
            panel.seamHeight.value = 10;
            panel.seamHeight.value = TUCK_BELOW_PX;
            expect([tucked.value, panel.height.value]).toEqual([false, MIN_HEIGHT]);
        });

        it(`stops at the floor without one`, () => {
            const panel = usePanelHeight(`dock`);
            panel.seamHeight.value = 10;
            expect([panel.height.value, panel.minHeight]).toEqual([MIN_HEIGHT, MIN_HEIGHT]);
        });
    });
});
