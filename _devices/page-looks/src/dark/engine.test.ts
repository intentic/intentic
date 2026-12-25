import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import { DarkPage, type Look } from "./engine.js";

// A colour is read by handing it to a canvas, which says it back as rgb: as every one here is written already.
class Canvas {
    getContext(): unknown {
        return { fillStyle: `` };
    }
}


class Steps {
    constructor(private readonly end: Readonly<Record<string, string>>) {}
    getKeyframes(): readonly Readonly<Record<string, string>>[] {
        return [{}, this.end];
    }
}

/** A fade of the page's own, as the engine tells of one that is running. */
class Fade {
    readonly effect: Steps;
    constructor(
        readonly transitionProperty: string,
        end: Readonly<Record<string, string>>,
    ) {
        this.effect = new Steps(end);
    }
    finish(): void {
        fades = fades.filter((fade) => fade !== this);
    }
}
let fades: Fade[] = [];
const paint = (surface: string, ink: string): void => {
    document.documentElement.style.backgroundColor = surface;
    document.documentElement.style.color = ink;
};

describe(`a page turned dark and back`, () => {
    beforeEach(() => {
        // The test's page draws nothing: no sheets of its own to wear, no canvas, and nothing at any point of it.
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
        Object.assign(document, { elementFromPoint: () => document.body });
        Object.assign(globalThis, { OffscreenCanvas: Canvas, KeyframeEffect: Steps, CSSTransition: Fade });
        fades = [];
        for (const [one, running] of [
            [document, () => fades],
            [document.documentElement, () => fades],
            [document.body, () => []],
        ] as const) {
            Object.defineProperty(one, `getAnimations`, { configurable: true, value: running });
        }
        paint(``, ``);
        document.body.innerHTML = `<p>Words</p>`;
    });

    it(`says how it looks every time, and is asked anew what it is by itself`, async () => {
        const said: Look[] = [];
        const page = new DarkPage({ fetchText: async () => undefined, fetchPicture: async () => undefined, say: (look) => said.push(look) });
        for (const look of [`ours`, `off`, `ours`, `off`] as const) {
            page.turn(look === `ours`);
            await waitFor(() => expect(said.at(-1)).toBe(look));
        }
        expect(said).toEqual([`ours`, `off`, `ours`, `off`]);

        // A site with two looks shows its dark one once it is told the reader likes dark.
        paint(`rgb(16, 20, 24)`, `rgb(230, 230, 230)`);
        page.turn(true);
        await waitFor(() => expect(said.at(-1)).toBe(`own`));
        page.turn(false);
    });

    it(`leaves a site to its own dark look when that comes by itself, however it fades in, and after it was turned off and on`, async () => {
        const said: Look[] = [];
        const page = new DarkPage({ fetchText: async () => undefined, fetchPicture: async () => undefined, say: (look) => said.push(look) });
        for (const look of [`ours`, `off`, `ours`] as const) {
            page.turn(look === `ours`);
            await waitFor(() => expect(said.at(-1)).toBe(look));
        }

        // Its script answers late, and what is on screen in that frame is still the light page.
        fades = [
            new Fade(`background-color`, { backgroundColor: `rgb(16, 20, 24)` }),
            new Fade(`color`, { color: `rgb(230, 230, 230)` }),
            new Fade(`opacity`, { opacity: `1` }),
        ];
        document.documentElement.className = `dark`;
        await waitFor(() => expect(said.at(-1)).toBe(`own`));
        expect(fades).toHaveLength(3);

        // And turned light by its own switch, it is made dark again.
        fades = [];
        paint(`rgb(255, 255, 255)`, `rgb(20, 20, 20)`);
        document.documentElement.className = ``;
        await waitFor(() => expect(said.at(-1)).toBe(`ours`));
        page.turn(false);
    });

    it(`changes at once, with no colour of the page's left on its way`, () => {
        const page = new DarkPage({ fetchText: async () => undefined, fetchPicture: async () => undefined, say: () => undefined });
        const slide = new Fade(`transform`, { transform: `none` });
        for (const on of [true, false]) {
            fades = [new Fade(`color`, { color: `rgb(1, 2, 3)` }), slide];
            page.turn(on);
            expect(fades).toEqual([slide]);
        }
    });
});
