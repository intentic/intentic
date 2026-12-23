import "@intentic/testing/dom";
import { readRgb, toLch, toRgb, written } from "./colour.js";
import { dark } from "./curves.js";
import { WAS, wasOf } from "./declarations.js";
import { isDarkGround, Shapes } from "./shapes.js";

interface Drawn {
    readonly ground?: string;
    readonly size?: readonly [width: number, height: number];
    readonly within?: Element;
}

/** `colour` as a surface is in the dark. */
const inDark = (colour: string): string => {
    const rgb = readRgb(colour);
    return rgb === undefined ? `rgba(0, 0, 0, 0)` : written(toRgb(dark(`surface`, toLch(rgb))));
};

describe(`a small dark shape`, () => {
    let shapes: Shapes;
    const drawn = new Map<Element, string | undefined>();
    const draw = (name: string, { ground, size = [120, 40], within = document.body }: Drawn): Element => {
        const element = document.createElement(`div`);
        element.className = name;
        element.getBoundingClientRect = () => new DOMRect(0, 0, ...size);
        within.append(element);
        drawn.set(element, ground);
        shapes.dark.add(`.${name}`);
        return element;
    };
    const raised = (): readonly string[] => {
        shapes.soon(new Set([document]));
        jest.advanceTimersByTime(3000);
        return [...shapes.sheet.cssRules].map((rule) => /^div\.(\w+)/.exec(rule.cssText)?.[1] ?? rule.cssText);
    };

    beforeEach(() => {
        jest.useFakeTimers();
        shapes = new Shapes(readRgb);
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [shapes.sheet] });
        jest.spyOn(CSS, `supports`).mockReturnValue(true);
        // The test's page works no style out: each element says what it was given, and is what the curve makes of that.
        jest.spyOn(globalThis, `getComputedStyle`).mockImplementation((element) => {
            const was = drawn.get(element);
            const style = { backgroundImage: `none`, backgroundColor: was === undefined ? `rgba(0, 0, 0, 0)` : inDark(was) };
            // SAFETY: as much of a style as is asked for here.
            return { ...style, getPropertyValue: (name: string) => (name === WAS ? (was ?? ``) : ``) } as unknown as CSSStyleDeclaration;
        });
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        document.body.replaceChildren();
        drawn.clear();
    });

    it(`is lifted off a page it would sink into, black as well as near it`, () => {
        draw(`near`, { ground: `#1a1a1a` });
        draw(`black`, { ground: `#000000` });
        expect(raised()).toEqual([`near`, `black`]);
        expect(shapes.sheet.cssRules[0]?.cssText).toContain(`var(${WAS})`);
    });

    it(`is left where it stands: on a dark header it was never apart from, or light enough by itself`, () => {
        const header = draw(`header`, { ground: `#111111`, size: [1200, 60] });
        draw(`link`, { ground: `#111111`, within: header });
        draw(`grey`, { ground: `#444444` });
        expect(raised()).toEqual([]);
    });

    it(`is not looked for on a page that is light again`, () => {
        draw(`near`, { ground: `#1a1a1a` });
        document.adoptedStyleSheets = [];
        expect(raised()).toEqual([]);
        document.adoptedStyleSheets = [shapes.sheet];
        expect(raised()).toEqual([`near`]);
    });
});

it(`is known by its rule: dark, or a colour only the page can say`, () => {
    const read = (text: string) => {
        const rgb = readRgb(text);
        return rgb === undefined ? undefined : toLch(rgb);
    };
    const isDark = (value: string): boolean => isDarkGround(value, { read });
    expect([`#111`, `var(--button)`, `rgb(26, 54, 93)`].map(isDark)).toEqual([true, true, true]);
    expect([`#fff`, `#777`, `rgba(0, 0, 0, 0.4)`, `none`].map(isDark)).toEqual([false, false, false, false]);
});

it(`has what it was kept in its own rule, as strong as the rule says it`, () => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`.a{background-color:#111!important}.b{color:red}`);
    const [first, second] = [...sheet.cssRules].map((rule) => (rule instanceof CSSStyleRule ? wasOf(rule.style) : undefined));
    expect(first).toEqual({ property: WAS, value: `rgb(17, 17, 17)`, priority: `important` });
    expect(second).toBeUndefined();
});
