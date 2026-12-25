import { effectScope, nextTick, ref } from "vue";
import { fitNameplate, type NameplateWidths, useNameplateFit } from "./nameplateFit";

// The order the heading gives way in, as the widths a pane hands it. A browser measures them; here they are the numbers
// the demo's acme-shop heading came to (2026-12-05): a 130px name, a 40px version, the image folded to 26px and whole
// at 410px.
const acme = (area: number, overrides: Partial<NameplateWidths> = {}): NameplateWidths => ({
    area,
    name: 130,
    gap: 16,
    version: 40,
    factsGap: 6,
    imageFolded: 26,
    imageWhole: 410,
    ...overrides,
});

it.each([
    // 130 + 16 + 410 + 6 + 40 = 602, and a fraction of a pixel read back under what was laid out folds nothing.
    { area: 602, stacked: false, imageWhole: true },
    { area: 601.6, stacked: false, imageWhole: true },
    // The image folds before the facts leave the name's line; 130 + 16 + 26 + 6 + 40 = 218 still holds them all.
    { area: 601, stacked: false, imageWhole: false },
    { area: 218, stacked: false, imageWhole: false },
    { area: 217, stacked: true, imageWhole: false },
    // Under a long name the facts have the whole column again.
    { area: 460, over: { name: 420 }, stacked: true, imageWhole: true },
    // No gap is counted for a chip that is not there.
    { area: 186, over: { imageFolded: 0, imageWhole: 0 }, stacked: false, imageWhole: true },
    { area: 185, over: { imageFolded: 0, imageWhole: 0 }, stacked: true, imageWhole: true },
    { area: 556, over: { version: 0 }, stacked: false, imageWhole: true },
    { area: 555, over: { version: 0 }, stacked: false, imageWhole: false },
    { area: 80, over: { version: 0, imageFolded: 0, imageWhole: 0 }, stacked: false, imageWhole: true },
])(`fits $area px (with $over): stacked $stacked, image whole $imageWhole`, ({ area, over, stacked, imageWhole }) => {
    expect(fitNameplate(acme(area, over))).toEqual({ stacked, imageWhole });
});

// Vue empties a template ref to null as its element goes: a sandbox that restarted took its version and image off the
// heading, and the watch threw on the null it was handed (2026-12-23).
it(`goes on fitting the heading when a fact leaves it`, async () => {
    const realObserver = globalThis.ResizeObserver;
    const observed: unknown[] = [];
    globalThis.ResizeObserver = class {
        observe(target: Element): void {
            getComputedStyle(target);
            observed.push(target);
        }
        unobserve(): void {}
        disconnect(): void {
            observed.length = 0;
        }
    };
    const scope = effectScope();
    try {
        const [area, name] = [document.createElement(`div`), document.createElement(`div`)];
        const version = ref<HTMLElement | null>(document.createElement(`span`));
        const image = ref<HTMLElement | null>(document.createElement(`span`));
        const imageText = ref<HTMLElement | null>(document.createElement(`span`));
        const fit = scope.run(() =>
            useNameplateFit({ area: ref(area), name: ref(name), version, image, imageText, said: () => String(version.value === null) }),
        );
        expect(observed).toHaveLength(4);
        version.value = null;
        image.value = null;
        imageText.value = null;
        await nextTick();
        expect(observed).toEqual([area, name]);
        expect(fit?.value).toEqual({ stacked: false, imageWhole: true });
    } finally {
        scope.stop();
        globalThis.ResizeObserver = realObserver;
    }
});
