import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { filedSelectors, filedSheet } from "../../vite.selectors";

// The build respells the selectors a browser would otherwise ask of every element on the page (vite.selectors.ts), and the
// sheets this product writes leave it none it cannot respell. Each such rule is tried on every element at every restyle.

it(`cuts Tailwind's space and divide rules where the browser can skip them`, () => {
    expect(filedSelectors(`:where(.divide-y > :not(:last-child))`)).toBe(`:where(.divide-y) > :where(:not(:last-child))`);
    expect(filedSelectors(`:where(.divide-line\\/20>:not(:last-child))`)).toBe(`:where(.divide-line\\/20) > :where(:not(:last-child))`);
    // As the dev server hands it over, nested in its class.
    expect(filedSelectors(`:where(& > :not(:last-child))`)).toBe(`:where(&) > :where(:not(:last-child))`);
    expect(filedSelectors(`:where(.shot, .shot *)`)).toBe(`:where(.shot), :where(.shot) :where(*)`);
    expect(filedSelectors(`:is(.\\*\\:h-8 > *)`)).toBe(`.\\*\\:h-8 > *`);
});

it(`spells a list of choices out, where each choice weighs the same`, () => {
    expect(filedSelectors(`[data-skin="silver"] :is(.rail, .bar):hover::before`)).toBe(
        `[data-skin="silver"] .rail:hover::before, [data-skin="silver"] .bar:hover::before`,
    );
    expect(filedSelectors(`.prose > :is(h1, h2):not(:first-child), .x`)).toBe(`.prose > h1:not(:first-child), .prose > h2:not(:first-child), .x`);
    expect(filedSelectors(`:is(.a .b, .c .d):not(.e)`)).toBe(`.a .b:not(.e), .c .d:not(.e)`);
    expect(filedSelectors(`.shot :where(button, .b)`)).toBe(`.shot :where(button), .shot :where(.b)`);
});

it(`leaves what would come to weigh or match something else`, () => {
    for (const selector of [
        // The list gives the tag the class's weight.
        `.a :is(.b, h2)`,
        // `.a` may stand above `.x`, which `.x .a .b` would not match.
        `.x :is(.a .b, .c .d)`,
        `.a:is(.b, .c)`,
        `:is(.p, .q) svg`,
        `.a > :is(p:hover, .b)`,
        `.a[title=":is(b, c)"]`,
    ]) {
        expect(filedSelectors(selector)).toBe(selector);
    }
});

it(`matches the same elements as before`, () => {
    document.body.innerHTML = `<div class="a"><p class="b">1</p><section class="c"><h2 class="d">2</h2><h3>3</h3><p class="b d">4</p></section><i>5</i></div><p class="b">6</p>`;
    for (const selector of [
        `:where(.a > :not(:last-child))`,
        `:where(.a, .c *)`,
        `.a :is(h2, h3)`,
        `.c > :is(.b, .d)`,
        `:is(.a .b, .c .d):not(.x)`,
        `:is(.c > *)`,
    ]) {
        const found = (list: string): Element[] => [...document.querySelectorAll(list)];
        expect(found(filedSelectors(selector))).toEqual(found(selector));
        expect(found(selector).length).toBeGreaterThan(0);
    }
});

it(`touches nothing in a sheet but its selectors`, () => {
    const sheet = `/* :where(.x > .y) { */ @import "a;b";@media (width >= 1px){:where(.a\\/2>:not(:last-child)),.k{color:red}}@supports selector(:is(.a, .b)){.q{background:url("data:image/svg+xml,{:is(.a, .b)")}}`;
    expect(filedSheet(sheet)).toBe(sheet.replace(`:where(.a\\/2>:not(:last-child)),.k{`, `:where(.a\\/2) > :where(:not(:last-child)), .k {`));
});

const REPO = join(import.meta.dir, `../../../..`);
const ROOTS = [`_editor/web/src`, `_editor/ui/src`, `_editor/desktop-app/src`, `_editor/share-view/src`, `_editor/share-viewer/src`, `_extensions`];
const BUILT = /(?:^|\/)(?:node_modules|dist)\//;
const selectorsOf = (css: string): string[] =>
    [...css.replaceAll(/\/\*[\s\S]*?\*\/|@(?:source|import)[^;]*;/g, ``).matchAll(/([^{};]+)\{/g)]
        .map(([, selector]) => selector!.trim())
        .filter((selector) => !/^[@$]|^(?:from|to|[\d.]+%)/.test(selector));

// Whether every element is asked: neither the last part nor anything before it says a name the browser can look up. It looks
// into a list of one, never into a list of several, and finds a skin or a mode on the root to stand over everything.
const asksAll = (selector: string): boolean => {
    const plain = selector
        .replaceAll(/\\./g, `x`)
        .replaceAll(/(?::root)?(?:\[data-(?:skin|mode|wallpaper|motion|motion-rest)(?:=[^\]]*)?\])+(?=\s)/g, ``);
    const opened = plain.replaceAll(/:(?:is|where|deep)\(([^(),]*)\)/g, `$1`);
    return !/[.#[]|:root|(?:^|[\s>+~])[a-z]/i.test(opened.replaceAll(/:[a-z-]+\((?:[^()]|\([^()]*\))*\)/g, ``));
};

it(`knows a rule asked of every element`, () => {
    expect([`*`, `::before`, `[data-skin="silver"] *`, `:root[data-mode="dark"] :is(.a, .b)`, `:focus-visible`, `::selection`].map(asksAll)).toEqual([
        true,
        true,
        true,
        true,
        true,
        true,
    ]);
    expect([`.a > *`, `:where(.a) :where(*)`, `.a::before`, `[data-skin="silver"] .a`, `button`, `.a + *`].map(asksAll)).toEqual([
        false,
        false,
        false,
        false,
        false,
        false,
    ]);
});

// The resets that are about every element, and what a browser without inherited highlights needs (styles.css).
const MEANT = new Set([
    `*`,
    `::before`,
    `::after`,
    `:where(*)`,
    `:focus-visible`,
    `::-webkit-scrollbar`,
    `::-webkit-scrollbar-thumb`,
    `::-webkit-scrollbar-thumb:hover`,
    `:root[data-motion="reduced"] *`,
    `:root[data-motion="reduced"] *::before`,
    `:root[data-motion="reduced"] *::after`,
    `::highlight(message-find)`,
    `::highlight(message-find-current)`,
]);
const SKIN_PARTS = /^\[data-skin="[a-z]+"\] ::(?:selection|-webkit-scrollbar-thumb(?::hover)?)$/;

// A component's own block is not respelled, so it is held to what it wrote.
const sheetsOf = (file: string): readonly string[] => {
    const text = readFileSync(join(REPO, file), `utf8`);
    return file.endsWith(`.css`) ? [filedSheet(text)] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, css]) => css!);
};
const oneByOne = (list: string): string[] => list.split(/,(?![^()]*\))/).map((selector) => selector.trim().replaceAll(/\s+/g, ` `));

it(`has none it did not mean in the app's own sheets`, () => {
    const files = ROOTS.flatMap((root) => globSync(`${root}/**/*.{css,vue}`, { cwd: REPO })).filter((file) => !BUILT.test(file));
    const asked = files.flatMap((at) =>
        sheetsOf(at)
            .flatMap(selectorsOf)
            .flatMap(oneByOne)
            .map((selector) => ({ selector, at })),
    );
    expect(asked.length).toBeGreaterThan(1000);
    expect(
        asked
            .filter(({ selector }) => !selector.includes(`&`) && asksAll(selector) && !MEANT.has(selector) && !SKIN_PARTS.test(selector))
            .map(({ selector, at }) => `${at}: ${selector}`),
    ).toEqual([]);
});
