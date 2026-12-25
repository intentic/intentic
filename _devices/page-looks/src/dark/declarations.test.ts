import { contrast, readRgb, toLch } from "./colour.js";
import { read, type Style } from "./declarations.js";
import { recolour } from "./values.js";
import { Variables } from "./variables.js";

const NAMED: Readonly<Record<string, string>> = {
    white: `#ffffff`,
    black: `#000000`,
    red: `#ff0000`,
    "hsl(0 0% 100%)": `#ffffff`,
    "rgb(255 255 255)": `#ffffff`,
};

/** A rule as the engine holds one: longhands in order, and nothing in a longhand whose shorthand has a variable in it. */
const style = (declarations: Readonly<Record<string, string>>): Style & { readonly held: Map<string, string> } => {
    const held = new Map(Object.entries(declarations));
    const names = (): string[] => [...held.keys()].flatMap((name) => (name === `background` ? [`background-color`, `background-image`] : [name]));
    return new Proxy({} as Style & { readonly held: Map<string, string> }, {
        get: (_, key) => {
            switch (key) {
                case `held`:
                    return held;
                case `length`:
                    return names().length;
                case `getPropertyValue`:
                    return (name: string) => held.get(name) ?? ``;
                case `getPropertyPriority`:
                    return () => ``;
                case `setProperty`:
                    return (name: string, value: string) => held.set(name, value);
                case `removeProperty`:
                    return (name: string) => held.delete(name);
                default:
                    return names()[Number(key)];
            }
        },
    });
};

const page = () => {
    const colours = recolour(
        (text) => (NAMED[text] === undefined ? undefined : readRgb(NAMED[text])),
        (name, role) => variables.use(name, role),
    );
    const variables: Variables = new Variables(
        (value, role) => colours.value(value, role),
        (to, { property, value }) => to.setProperty(property, value),
    );
    const rule = (declarations: Readonly<Record<string, string>>) => {
        const own = style(declarations);
        const found = read(own, colours);
        found.variables.forEach(({ property, value, priority }) => variables.set(property, { style: own, value, priority }));
        found.changes.forEach(({ property, value }) => own.setProperty(property, value));
        return Object.fromEntries(own.held);
    };
    return { rule, colours };
};

const light = (value: string | undefined): number => toLch(readRgb(value ?? ``) ?? { r: 0, g: 0, b: 0, a: 1 }).l;

describe(`a rule in the dark`, () => {
    it(`keeps a card above its page, and text on both readable`, () => {
        const { rule } = page();
        const [body, card] = [rule({ "background-color": `#f5f5f5`, color: `#222222` }), rule({ "background-color": `white`, color: `#666666` })];
        expect(light(card[`background-color`])).toBeGreaterThan(light(body[`background-color`]));
        for (const { "background-color": surface = ``, color = `` } of [body, card]) {
            expect(contrast(readRgb(color)!, readRgb(surface)!)).toBeGreaterThan(4.5);
        }
        expect(light(card[`color`])).toBeLessThan(light(body[`color`]));
    });

    it(`leaves dark words on a button that stays yellow, and white ones on a blue one`, () => {
        const { rule } = page();
        const warn = rule({ "background-color": `#ffc107`, color: `#212529` });
        expect(warn[`color`]).toBe(`#212529`);
        expect(light(warn[`background-color`])).toBeGreaterThan(0.66);
        const primary = rule({ "background-color": `#0d6efd`, color: `white` });
        expect(contrast(readRgb(primary[`color`]!)!, readRgb(primary[`background-color`]!)!)).toBeGreaterThan(4);
    });

    it(`changes a gradient's stops and a shadow's colour, and nothing else of either`, () => {
        const { rule } = page();
        const made = rule({
            "background-image": `linear-gradient(135deg, rgb(255, 255, 255) 10%, red 90%), url("red.png")`,
            "box-shadow": `rgba(0, 0, 0, 0.1) 0px 1px 2px 0px`,
            "transition-property": `color`,
        });
        expect(made[`background-image`]).toMatch(
            /^linear-gradient\(135deg, rgb\(\d+, \d+, \d+\) 10%, rgb\(\d+, \d+, \d+\) 90%\), url\("red\.png"\)$/,
        );
        expect(made[`box-shadow`]).toBe(`rgba(0, 0, 0, 0.17) 0px 1px 2px 0px`);
        expect(made[`transition-property`]).toBe(`color`);
    });
});

describe(`a variable`, () => {
    it(`is left as it was, and given again for each thing it is used for, wherever it is set`, () => {
        const { rule } = page();
        const early = rule({ "background-color": `var(--panel)` });
        // Not set anywhere yet: worked out where it is used.
        expect(early[`background-color`]).toContain(`oklab(from var(--panel)`);
        const root = { "--panel": `#ffffff`, "--same": `var(--panel)`, "--gap": `4px` };
        const own = page();
        const card = own.rule(root) && own.rule({ "background-color": `var(--same)`, color: `var(--panel, black)` });
        expect(card[`background-color`]).toBe(`var(--intentic-surface-same)`);
        expect(card[`color`]).toMatch(/^var\(--intentic-ink-panel, rgb\(\d+, \d+, \d+\)\)$/);
    });

    it(`keeps its own opacity where only that is one`, () => {
        const { rule } = page();
        expect(rule({ "background-color": `rgb(255 255 255 / var(--opacity))` })[`background-color`]).toMatch(
            /^rgb\(\d+ \d+ \d+ \/ var\(--opacity\)\)$/,
        );
        expect(rule({ background: `rgb(var(--panel-rgb))` })[`background`]).toContain(`oklab(from rgb(var(--panel-rgb))`);
    });
});
