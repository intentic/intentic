import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

// A SIBLING RULE NAMES WHAT IT STANDS BESIDE. `:not(.a) ~ :not(.a)` or `div + div` has no class, id or attribute before
// its `+` or `~`, so the browser cannot tell which inserted element it is about: every insertion anywhere in the app
// restyles the whole list around it. One such rule in the chat's sheet cost the board 130ms a card (2026-12-22).

const ROOTS = [join(import.meta.dir, `..`), join(import.meta.dir, `../../../ui/src`)];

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

const selectorsOf = (css: string): string[] =>
    [...css.replaceAll(/\/\*[\s\S]*?\*\//g, ``).matchAll(/([^{};]+)\{/g)].map(([, selector]) => selector!.trim()).filter((selector) => !selector.startsWith(`@`));

it(`knows a sibling rule that names nothing`, () => {
    expect([`.a > :not(.b) ~ :not(.b)::before`, `.a > :is(p, div) + :is(p, div)`, `.a > * + *`, `li + li`].map(unnamed)).toEqual([true, true, true, true]);
    expect([`.a ~ .a::before`, `.a + *`, `.a > :is(.b, .c) + p`, `[data-x] ~ div`, `.a > :hover ~ .b`, `.a > :nth-child(2n + 1)`].map(unnamed)).toEqual([false, false, false, false, false, false]);
});

it(`has none in the app's own styles`, () => {
    const found = ROOTS.flatMap((root) =>
        globSync(`**/*.{css,vue}`, { cwd: root }).flatMap((file) => {
            const text = readFileSync(join(root, file), `utf8`);
            const sheets = file.endsWith(`.css`) ? [text] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(([, css]) => css!);
            return sheets.flatMap(selectorsOf).filter(unnamed).map((selector) => `${file}: ${selector}`);
        }),
    );
    expect(found).toEqual([]);
});
