import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";

/* Compact (100%) is the shipped default — no attribute, drawn at the app's base zoom alone (UI_BASE). */

// Storage and the anti-flash attribute are read once, at module scope, so each case needs its own evaluation of it.
const TEXT_SIZE = import.meta.resolve("@intentic/ui/text-size");
const load = () => freshImport<typeof import("@intentic/ui/text-size")>(TEXT_SIZE, import.meta.url);

beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute(`data-text-size`);
});

describe(`useTextSize`, () => {
    it(`ignores a stored value that is not a size`, async () => {
        localStorage.setItem(`ui-text-size`, `110%`);
        const { useTextSize } = await load();

        expect(useTextSize().textSize.value).toBe(`compact`);
    });

    it(`steps a rung at a time from the zoom keys, held at both ends, and resets to Compact`, async () => {
        const { useTextSize, TEXT_SIZES } = await load();
        const { stepTextSize, textSize, percent } = useTextSize();

        stepTextSize(1);
        expect(textSize.value).toBe(`default`);
        stepTextSize(1);
        stepTextSize(1);
        expect(textSize.value).toBe(`135`);
        expect(percent.value).toBe(135);
        expect(document.documentElement.getAttribute(`data-text-size`)).toBe(`135`);

        for (const _ of TEXT_SIZES) {
            stepTextSize(1);
        }
        expect(textSize.value).toBe(`200`);
        for (const _ of TEXT_SIZES) {
            stepTextSize(-1);
        }
        expect(textSize.value).toBe(`90`);
        expect(percent.value).toBe(90);

        stepTextSize(0);
        expect(textSize.value).toBe(`compact`);
        expect(document.documentElement.hasAttribute(`data-text-size`)).toBe(false);
    });
});
