import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A SIBLING RULE NAMES WHAT IT STANDS BESIDE. `:not(.a) ~ :not(.a)` or `div + div` has no class, id or attribute before
// its `+` or `~`, so the browser cannot tell which inserted element it is about: every insertion anywhere in the app
// restyles the whole list around it. One such rule in the chat's sheet cost the board 130ms a card (2026-12-22).

//
// The same holds for a parent rule: `:has(> .ui-icon)` with nothing before the colon asks it of every element there is, so
// each insertion had the whole page's styles worked out again: 100ms of every page's opening (2026-12-22).
//
// Everything that draws in a window is held to it: the app and its kit, the extensions, the desktop app's own pages, the
// pages read outside the app, and the site.
const REPO = join(import.meta.dir, `../../../..`);
const ROOTS = [`_editor/web/src`, `_editor/ui/src`, `_editor/desktop-app/src`, `_editor/share-viewer`, `_editor/share-view`, `_extensions`, `_shared/entry-css`, `_site/site/src`, `_site/demo/src`];
const BUILT = /(?:^|\/)(?:node_modules|dist)\//;

// A class, an id, an attribute, or a state the element is in, which the browser hears change.
const NAMES = /[.#[]|:(?:hover|focus|active|checked|disabled|open)/;

// The compound before each sibling combinator, with what it is not left out: `:not(.a)` names nothing.
const unnamed = (selector: string): boolean => {
    const flat = selector.replaceAll(/\\./g, `x`).replaceAll(/\[[^\]]*\]/g, `[x]`);
    let bare = flat;
    for (let before = ``; before !== bare; ) {
        before = bare;
        bare = bare.replaceAll(/:not\([^()]*\)/g, `:no`).replaceAll(/:(?:is|where|has)\(([^()]*)\)/g, (_all, inner: string) => (/[.#[]/.test(inner) ? `.x` : `:no`)).replaceAll(/:nth-[a-z-]+\([^()]*\)/g, `:nth`);
    }
    return [...bare.matchAll(/([^\s>+~,&]*)\s*[+~]\s*[^\s=]/g)].some(([, left]) => left !== `` && !NAMES.test(left!));
};

// A `:has()` whose own element says nothing else about itself. A rare tag is enough of a name (`body`, `label`): the browser
// keeps rules by tag, so only those elements are asked; a <div> or a <span> is most of the page.
const RARE_TAG = /^(?!div\b|span\b)[a-z]/;
const unnamedParent = (selector: string): boolean => {
    let bare = selector.replaceAll(/\\./g, `x`).replaceAll(/\[[^\]]*\]/g, `[x]`);
    for (let before = ``; before !== bare; ) {
        before = bare;
        bare = bare.replaceAll(/:has\([^()]*\)/g, `\u0001`).replaceAll(/:(?!where|is|not)[a-z-]+\(([^()]*)\)/g, `:x`).replaceAll(/:(?:where|is|not)\(([^()]*)\)/g, `$1`);
    }
    return bare.split(/[\s>+~,]+/).some((compound) => compound.includes(`\u0001`) && !NAMES.test(compound.replaceAll(`\u0001`, ``)) && !RARE_TAG.test(compound));
};

const selectorsOf = (css: string): string[] =>
    [...css.replaceAll(/\/\*[\s\S]*?\*\//g, ``).matchAll(/([^{};]+)\{/g)].map(([, selector]) => selector!.trim()).filter((selector) => !selector.startsWith(`@`));

it(`knows a sibling rule that names nothing`, () => {
    expect([`.a > :not(.b) ~ :not(.b)::before`, `.a > :is(p, div) + :is(p, div)`, `.a > * + *`, `li + li`].map(unnamed)).toEqual([true, true, true, true]);
    expect([`.a ~ .a::before`, `.a + *`, `.a > :is(.b, .c) + p`, `[data-x] ~ div`, `.a > :hover ~ .b`, `.a > :nth-child(2n + 1)`].map(unnamed)).toEqual([false, false, false, false, false, false]);
});

it(`knows a parent rule that names nothing`, () => {
    expect([`:where(:has(> .ui-icon))`, `:has(.a)`, `div:has(> .a)`, `.a > :not(:has(.b))`].map(unnamedParent)).toEqual([true, true, true, true]);
    expect([`.a:has(.b)`, `body:has(> .a:not([x])) .b`, `.a:not(:has(.b))`, `.a:has(> p:only-child:empty)::before`, `.a:not(.c):has(.b) > .d`, `.a:has(+ .a:is([x], :hover)) .d`].map(unnamedParent)).toEqual([false, false, false, false, false, false]);
});

const sheets = ROOTS.flatMap((root) =>
    globSync(`**/*.{css,vue,astro}`, { cwd: join(REPO, root) })
        .filter((file) => !BUILT.test(file))
        .flatMap((file) => {
            const text = readFileSync(join(REPO, root, file), `utf8`);
            const styles = file.endsWith(`.css`) ? [text] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, css]) => css!);
            return styles.flatMap(selectorsOf).map((selector) => ({ selector, at: `${root}/${file}: ${selector}` }));
        }),
);

it(`has neither in any page of the product`, () => {
    expect(sheets.length).toBeGreaterThan(1000);
    expect(sheets.filter(({ selector }) => unnamed(selector) || unnamedParent(selector)).map(({ at }) => at)).toEqual([]);
});
