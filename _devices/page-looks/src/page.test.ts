import { waitFor } from "@intentic/testing/bun";
import "@intentic/testing/dom";
import type { Settings } from "./settings.js";

// Neither canvas nor drawing in the test's page, and one rule of the engines' that it lacks: a sheet is worn by the document
// it was made in and by no other.
class Canvas {
    getContext(): unknown {
        return { fillStyle: `` };
    }
}
/** Nothing fades here. */
class Fade {
    readonly effect = null;
}
const madeIn = new WeakMap<CSSStyleSheet, Document>();
const Plain = CSSStyleSheet;
class Sheet extends Plain {
    constructor(options?: CSSStyleSheetInit) {
        super(options);
        madeIn.set(this, document);
    }
}
const drawn = (page: Document): Document => {
    let worn: readonly CSSStyleSheet[] = [];
    Object.defineProperty(page, `adoptedStyleSheets`, {
        configurable: true,
        get: () => worn,
        set: (sheets: readonly CSSStyleSheet[]) => {
            if (sheets.some((sheet) => madeIn.get(sheet) !== page)) {
                throw new Error(`Sharing constructed stylesheets in multiple documents is not allowed`);
            }
            worn = sheets;
        },
    });
    Object.assign(page, { elementFromPoint: () => page.body, getAnimations: () => [] });
    for (const one of [page.documentElement, page.body]) {
        Object.assign(one, { getAnimations: () => [] });
    }
    return page;
};

interface Link {
    intenticLooks?: Settings;
    intenticLooksSay?: (word: string) => void;
    intenticLooksTold?: (settings: Settings) => void;
    webkit?: { readonly messageHandlers: { readonly intenticLooksSay: { postMessage(word: string): Promise<string> } } };
}
// SAFETY: this world's own globals, as page.ts has them.
const link = globalThis as unknown as Link;
const dark = (on: boolean): Settings => ({ dark: { on, sites: {} } });

describe(`the script in a frame`, () => {
    const first = document;
    const said: string[] = [];
    beforeAll(async () => {
        Object.assign(globalThis, { OffscreenCanvas: Canvas, CSSStyleSheet: Sheet, CSSTransition: Fade });
        link.intenticLooks = dark(true);
        link.intenticLooksSay = (word) => said.push(word);
        drawn(document);
        // allow(test-dynamic-import): the script runs as it is loaded, and what it runs in has to stand before it.
        await import(`./page.js`);
        await waitFor(() => {
            if (first.adoptedStyleSheets.length === 0) {
                throw new Error(`the page was not drawn`);
            }
        });
    });
    afterAll(() => {
        link.intenticLooksTold?.(dark(false));
        Object.assign(globalThis, { document: first, CSSStyleSheet: Plain });
    });

    it(`goes on with the page that takes over the window of the empty one, and leaves the page's own frames alone`, async () => {
        const cancelled: number[] = [];
        const cancel = globalThis.cancelAnimationFrame;
        const next = drawn(first.implementation.createHTMLDocument(`Next`));
        Object.assign(globalThis, { document: next, cancelAnimationFrame: (frame: number) => cancelled.push(frame) });

        said.length = 0;
        dispatchEvent(new Event(`pagehide`));
        await waitFor(() => {
            expect(next.adoptedStyleSheets.length).toBeGreaterThan(0);
            expect(said.map((word) => (JSON.parse(word) as { readonly say: string }).say)).toContain(`hide`);
        });
        // A frame's number begins again with the document: one asked for in the first is another's here.
        expect(cancelled.filter((frame) => frame !== 0)).toEqual([]);
        globalThis.cancelAnimationFrame = cancel;

        link.intenticLooksTold?.(dark(false));
        expect(next.adoptedStyleSheets).toEqual([]);
        link.intenticLooksTold?.(dark(true));
        await waitFor(() => expect(next.adoptedStyleSheets.length).toBeGreaterThan(0));
    });

    it(`takes the app's answer from the word itself where the engine gives it there, and does without where it has none`, async () => {
        const given = { hide: [`.house-ad`], anywhere: [], rules: [], generic: false, tells: false };
        const heard: string[] = [];
        delete link.intenticLooksSay;
        link.webkit = {
            messageHandlers: {
                intenticLooksSay: {
                    postMessage: (word) => {
                        const { say, id } = JSON.parse(word) as { readonly say: string; readonly id?: number };
                        heard.push(say);
                        return say === `hide`
                            ? Promise.resolve(JSON.stringify([id, JSON.stringify(given), ``]))
                            : Promise.reject(new Error(`no answer`));
                    },
                },
            },
        };
        const next = drawn(first.implementation.createHTMLDocument(`Third`));
        Object.assign(globalThis, { document: next });
        dispatchEvent(new Event(`pagehide`));
        await waitFor(() => {
            const rules = next.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules]);
            expect(rules.some((rule) => rule.cssText.includes(`.house-ad`))).toBe(true);
        });
        expect(heard).toEqual(expect.arrayContaining([`look`, `hide`]));
    });
});
