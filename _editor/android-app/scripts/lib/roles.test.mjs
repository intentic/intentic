import assert from "node:assert/strict";
import { test } from "node:test";
import { argb } from "./colour.mjs";
import { declarations, evaluate, rule, shadows, stops } from "./css.mjs";
import { roleColours } from "./roles.mjs";

const PRIMITIVES = `@theme { --color-white: #fff; --color-neutral-900: oklch(23% 0.008 65); /* a comment; with: colons */ }`;
const SEMANTIC = `
@theme {
    --color-surface-900: var(--color-neutral-900);
    --color-content: var(--role-content);
    --color-line:    var(--role-line);
    --color-not-a-role: var(--color-white);
}
:root {
    --role-content: var(--color-white);
    --role-line:    color-mix(in oklab, var(--color-content) 50%, transparent);
}
[data-mode="dark"] {
    --role-content: var(--color-surface-900);
}`;

test(`declarations keep the block each property sits in`, () => {
    assert.deepEqual(
        declarations(`:root { --a: #fff; } [data-mode="dark"] { --a: #000; }`).map(({ scope, name, value }) => [scope, name, value]),
        [
            [`:root`, `--a`, `#fff`],
            [`[data-mode="dark"]`, `--a`, `#000`],
        ],
    );
});

test(`every role resolves in each scheme, and a role built on another follows the scheme`, () => {
    const { light, dark } = roleColours(PRIMITIVES, SEMANTIC);
    assert.deepEqual(light, [
        [`content`, `#FFFFFFFF`],
        [`line`, `#80FFFFFF`],
    ]);
    assert.deepEqual(dark, [
        [`content`, `#FF201C19`],
        [`line`, `#80201C19`],
    ]);
});

test(`a value the generator cannot read stops it with the property's name`, () => {
    assert.throws(() => roleColours(``, `@theme { --color-x: var(--role-x); } :root { --role-x: hsl(1 2% 3%); }`), /--color-x: no colour reading for hsl\(1 2% 3%\)/);
    assert.throws(() => evaluate(`var(--a)`, (name) => (name === `--a` ? `var(--a)` : undefined)), /refers to itself/);
    assert.throws(() => evaluate(`var(--missing)`, () => undefined), /not declared/);
});

test(`a skin restates the dark scheme's roles and nothing of the light one`, () => {
    const skin = { name: `stone`, css: `[data-skin|="stone"] { --stone-gold: #c9a05c; --role-line: rgba(201, 160, 92, 0.1); } :root[data-skin|="stone"] { --role-content: var(--stone-gold); } .p-button { --role-content: #fff; }` };
    const { light, dark } = roleColours(PRIMITIVES, SEMANTIC, { dark: [skin] });
    assert.deepEqual(light, [
        [`content`, `#FFFFFFFF`],
        [`line`, `#80FFFFFF`],
    ]);
    assert.deepEqual(dark, [
        [`content`, `#FFC9A05C`],
        [`line`, `#1AC9A05C`],
    ]);
});

test(`a skin cut from another wears that one's roles, then its own, and leaves the look it was cut from alone`, () => {
    const stone = { name: `stone`, css: `[data-skin|="stone"] { --role-content: var(--stone-ink); --stone-ink: #c9a05c; --role-line: #111; }` };
    const dusk = { name: `stone-dusk`, css: `[data-skin="stone-dusk"] { --stone-ink: #171c29; } [data-skin="stone-dusk"] .card { --role-line: #fff; }` };
    const { dark, sunset } = roleColours(PRIMITIVES, SEMANTIC, { dark: [stone], sunset: [stone, dusk] });
    assert.deepEqual(dark, [
        [`content`, `#FFC9A05C`],
        [`line`, `#FF111111`],
    ]);
    assert.deepEqual(sunset, [
        [`content`, `#FF171C29`],
        [`line`, `#FF111111`],
    ]);
});

test(`a skin variant inherits its family's declarations and overrides them in sheet order`, () => {
    const css = `
        [data-skin|="stone"] { --role-content: #123456; --role-line: #abcdef; }
        [data-skin="stone"] { --role-content: #000; }
        [data-skin="stone-blue"] { --role-line: #4466aa; }`;
    const { dark } = roleColours(PRIMITIVES, SEMANTIC, { dark: [{ name: `stone-blue`, css }] });
    assert.deepEqual(dark, [
        [`content`, `#FF123456`],
        [`line`, `#FF4466AA`],
    ]);
});

test(`rgb() reads in both its syntaxes`, () => {
    assert.equal(argb(evaluate(`rgb(255 246 228 / 0.06)`, () => undefined)), `#0FFFF6E4`);
    assert.equal(argb(evaluate(`rgba(201, 160, 92, 0.1)`, () => undefined)), `#1AC9A05C`);
    assert.equal(argb(evaluate(`rgb(6 4 2)`, () => undefined)), `#FF060402`);
});

test(`rgb() resolves a custom property holding its channels`, () => {
    const lookup = (name) => (name === `--ui-shadow-tint` ? `61 40 22` : undefined);
    assert.equal(argb(evaluate(`rgb(var(--ui-shadow-tint) / 0.055)`, lookup)), `#0E3D2816`);
    assert.throws(() => evaluate(`rgb(var(--missing) / 0.055)`, lookup), /--missing is not declared/);
    assert.throws(() => evaluate(`rgb(var(--missing, invalid) / 0.055)`, lookup), /invalid rgb/);
});

test(`a rule is found by its selector whatever its whitespace, later blocks overriding earlier ones`, () => {
    const css = `.a:where(:not(.b, .c)) { color: #111; border-color: #222; }
    @layer components { .a:where(
        :not(.b,
            .c)
    ) { color: #333; } }`;
    const found = rule(css, `.a:where(:not(.b, .c))`);
    assert.equal(found.get(`color`), `#333`);
    assert.equal(found.get(`border-color`), `#222`);
    assert.throws(() => rule(css, `.a`), /no rule for \.a/);
});

test(`a shadow's layers and a gradient's stops give their colours, a var() standing for whole layers expanded`, () => {
    const values = new Map([[`--lip`, `inset 0 1px 0 rgb(255 255 255 / 0.8)`], [`--tone`, `#c25600`]]);
    const lookup = (name) => values.get(name);
    const layers = shadows(`var(--lip), 0 0 0 1px color-mix(in srgb, var(--tone) 20%, transparent), 0 3px 8px -4px rgb(61 40 22 / 0.16)`, lookup);
    assert.deepEqual(
        layers.map(({ inset, lengths, colour }) => [inset, lengths.join(` `), argb(colour)]),
        [
            [true, `0 1px 0`, `#CCFFFFFF`],
            [false, `0 0 0 1px`, `#33C25600`],
            [false, `0 3px 8px -4px`, `#293D2816`],
        ],
    );
    const lit = stops(`radial-gradient(1400px 900px at 0% 0%, rgb(236 200 140 / 0.075), rgb(236 200 140 / 0.02) 55%, transparent 85%)`, lookup);
    assert.deepEqual(lit.map(({ colour, at }) => [argb(colour), at]), [
        [`#13ECC88C`, []],
        [`#05ECC88C`, [`55%`]],
        [`#00000000`, [`85%`]],
    ]);
    const hatch = stops(`repeating-linear-gradient(135deg, color-mix(in oklab, var(--tone) 6%, transparent) 0 1px, transparent 1px 6px)`, lookup);
    assert.deepEqual(hatch.map(({ at }) => at), [[`0`, `1px`], [`1px`, `6px`]]);
});
