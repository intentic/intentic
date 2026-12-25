// Where the live picture sits while a new size is on its way: at its own size in the stage's corner, shrunk only to fit,
// never blown up, and kept 1:1 when it is only the rounding between the box asked and the picture made that is over.
import "@intentic/testing/dom";
import { stubGlobal } from "@intentic/testing/bun";
import { effectScope, nextTick, ref } from "vue";
import { fitPicture, type FitOptions, usePictureFit } from "./pictureFit";

test("a picture smaller than its stage stays at its own size rather than being blown up to fill it", () => {
    expect(fitPicture({ width: 1100, height: 800 }, 1, { width: 1800, height: 1100 })).toEqual({ width: 1100, height: 800 });
});

test("a picture larger than its stage shrinks to fit it, keeping its shape", () => {
    expect(fitPicture({ width: 1100, height: 800 }, 1, { width: 550, height: 724 })).toEqual({ width: 550, height: 400 });
    expect(fitPicture({ width: 1100, height: 800 }, 1, { width: 1100, height: 400 })).toEqual({ width: 550, height: 400 });
});

test("a picture under a pixel over its stage is kept 1:1, not resampled by a fraction of a percent", () => {
    expect(fitPicture({ width: 1234, height: 800 }, 1, { width: 1233.6, height: 800 })).toEqual({ width: 1234, height: 800 });
});

test("a display drawing two pixels per CSS pixel is shown at its CSS size", () => {
    expect(fitPicture({ width: 2200, height: 1600 }, 2, { width: 1800, height: 1100 })).toEqual({ width: 1100, height: 800 });
});

// A stage whose size the test sets, over a picture of 1280×880, and the sizes asked for it.
const fitted = async (options: FitOptions) => {
    let resized: ((width: number, height: number) => void) | undefined;
    stubGlobal(
        `ResizeObserver`,
        class {
            constructor(heard: (entries: readonly { contentRect: { width: number; height: number } }[]) => void) {
                resized = (width, height) => heard([{ contentRect: { width, height } }]);
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    const asked: (readonly [number, number])[] = [];
    const stage = ref<HTMLElement | null>(null);
    const picture = { painted: ref({ width: 1280, height: 880 }), edgeColour: () => `rgb(1, 2, 3)` };
    const view = { kind: ref(`media`), viewScale: ref(1), picture, requestSize: (width: number, height: number) => void asked.push([width, height]) };
    // SAFETY: the fit reads only these four members of a view.
    const fit = effectScope().run(() => usePictureFit(view as never, ref(false), stage, options))!;
    stage.value = document.createElement(`div`);
    await nextTick();
    return { fit, asked, size: (width: number, height: number) => resized?.(width, height) };
};

test("a window kept at its own size stands in the middle of the stage, on the stage's own dark", async () => {
    const own = ref(true);
    const { fit, size } = await fitted({ own });
    size(384, 640);
    expect(fit.box.value).toEqual({ width: `384px`, height: `264px`, left: `0px`, top: `188px` });
    expect(fit.gap.value).toBeUndefined();
    // Taken over, the page is laid out for this stage, and starts at its corner.
    own.value = false;
    expect(fit.box.value).toEqual({ width: `384px`, height: `264px` });
});

test("a phone's keyboard takes nothing from the page's size, and turning the phone does", async () => {
    const keyboard = ref(false);
    const { fit, asked, size } = await fitted({ keyboard });
    size(384, 640);
    keyboard.value = true;
    size(384, 340);
    expect(asked).toEqual([[384, 640]]);
    expect(fit.box.value).toEqual({ width: `384px`, height: `264px` });
    size(700, 120);
    expect(asked).toEqual([
        [384, 640],
        [700, 120],
    ]);
});
