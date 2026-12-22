import type { Plugin } from "vite";

// SELECTORS THE BROWSER CAN FILE (2026-12-22). A browser keeps its rules in drawers by the class, id, attribute or tag of
// the LAST part of the selector, and asks an element only the drawers it belongs to. A rule whose last part names nothing is
// asked of every element there is, each time any of them is styled. We had 285 of those, and one restyle of the board tried
// 2.4 million rules: with the selection colours (styles.css, `::highlight`) it took 46ms where it takes 11 now, and the
// same share came off every page, panel and list the app opens.
//
// Two spellings made nearly all of them, and both are good ones to write, so the build respells them instead:
//
// - Tailwind's `space-*` and `divide-*`, `:where(.divide-y > :not(:last-child))`. The class surface promised to extensions
//   (styles/opt-in/extension-surface.css) generates 134. The last part cannot be named, so what is needed is the early no: a
//   browser holds the names of an element's ancestors and skips a rule that asks for one it lacks, but it does not look for
//   them inside a `:where()` that holds the whole selector. `:where(.divide-y) > :where(:not(:last-child))` matches the same
//   elements at the same weight, and is skipped.
// - `.a :is(.b, .c)`: a list of choices is not a name. Spelled out as `.a .b, .a .c` each half has its drawer. Only where
//   every choice weighs the same, since `:is()` gives all of them the weight of its heaviest.

// `.a :is(.b, h2):hover::before`, cut into what stands before the list, its choices, and the states and the part after it.
const CHOICES = /^((?:.*[\s>+~])?):(is|where)\(([^()]*)\)((?::{1,2}[a-z-]+(?:\([^()]*\))?)*)$/s;
// A choice that is only names: a tag, classes, attributes. A state in one is left as it was written.
const CHOICE = /^(?:[a-z][a-z0-9-]*)?(?:\.(?:\\.|[\w-])+|\[[^\]]*\])*$/i;
const COMBINATOR = /[\s>+~]/;

// Where a selector is cut at its top level: a comma or a space inside `:is()`, `[x="a, b"]` or an escaped class is part of
// the selector it stands in.
const topLevel = (selector: string, cut: (char: string) => boolean): number[] => {
    const at: number[] = [];
    let depth = 0;
    for (let i = 0; i < selector.length; i += 1) {
        const char = selector[i]!;
        if (char === `\\`) {
            i += 1;
        } else if (char === `(` || char === `[`) {
            depth += 1;
        } else if (char === `)` || char === `]`) {
            depth -= 1;
        } else if (depth === 0 && cut(char)) {
            at.push(i);
        }
    }
    return at;
};

const splitList = (list: string): string[] => {
    const commas = topLevel(list, (char) => char === `,`);
    return [...commas, list.length].map((end, i) => list.slice(i === 0 ? 0 : commas[i - 1]! + 1, end).trim());
};

// `.a > .b` as `.a >` and `.b`: what stands before the last part, with the combinator that leads to it.
const lastPart = (selector: string): [before: string, last: string] => {
    const from = (topLevel(selector, (char) => COMBINATOR.test(char)).at(-1) ?? -1) + 1;
    return [selector.slice(0, from).trim(), selector.slice(from)];
};

const weight = (selector: string): string => {
    const names = selector.match(/\.(?:\\.|[\w-])+|\[[^\]]*\]/g)?.length ?? 0;
    const tags = selector.split(/[\s>+~]+/).filter((part) => /^[a-z]/i.test(part)).length;
    return `${names}.${tags}`;
};

// `:where(…)` and nothing else weighs nothing however it is cut: each choice apart, and its last part apart from the rest.
const weightless = (selector: string): string[] | undefined => {
    if (!selector.startsWith(`:where(`) || topLevel(selector, () => true).length !== `:where`.length || !selector.endsWith(`)`)) {
        return undefined;
    }
    return splitList(selector.slice(`:where(`.length, -1)).map((choice) => {
        const [before, last] = lastPart(choice);
        const [, left, combinator] = /^(.*?)\s*([>+~]?)$/s.exec(before)!;
        return left === `` ? `:where(${choice})` : `:where(${left})${combinator === `` ? ` ` : ` ${combinator} `}:where(${last})`;
    });
};

// `:is(.a > *)` and nothing else, Tailwind's `*:` variant: one choice weighs what it weighs without the list around it.
const alone = (selector: string): string | undefined => {
    if (!selector.startsWith(`:is(`) || topLevel(selector, () => true).length !== `:is`.length || !selector.endsWith(`)`)) {
        return undefined;
    }
    const inner = selector.slice(`:is(`.length, -1);
    return splitList(inner).length === 1 ? inner : undefined;
};

const respell = (selector: string): string[] => {
    const cut = weightless(selector);
    if (cut !== undefined) {
        return cut;
    }
    const inner = alone(selector);
    if (inner !== undefined) {
        return [inner];
    }
    const listed = CHOICES.exec(selector);
    if (listed === null) {
        return [selector];
    }
    const [, before = ``, kind, list = ``, after = ``] = listed;
    const choices = splitList(list);
    // A choice of several parts reads the same only with nothing before the list: in `.x :is(.a .b)` the `.a` may hold the `.x`.
    const named = (choice: string): boolean =>
        (before === `` ? choice.split(/[\s>+~]+/) : [choice]).every((part) => part !== `` && CHOICE.test(part));
    if (choices.length < 2 || !choices.every(named)) {
        return [selector];
    }
    if (kind === `where`) {
        return choices.map((choice) => `${before}:where(${choice})${after}`);
    }
    return choices.every((choice) => weight(choice) === weight(choices[0]!)) ? choices.map((choice) => `${before}${choice}${after}`) : [selector];
};

/** A rule's selector list, respelled so that the browser can file it or skip it. The same elements at the same weight. */
export const filedSelectors = (list: string): string => (/:is\(|:where\(/.test(list) ? splitList(list).flatMap(respell).join(`, `) : list);

// The text before each `{`, comments skipped whole. An at-rule's own words hold no selector list, and are left alone.
const PRELUDE = /\/\*[\s\S]*?\*\/|((?:\\.|[^{};/\\]|\/(?!\*))*:(?:is|where)\((?:\\.|[^{};/\\]|\/(?!\*))*)\{/g;

export const filedSheet = (css: string): string =>
    css.replaceAll(PRELUDE, (whole: string, list: string | undefined) => {
        if (list === undefined || list.trimStart().startsWith(`@`)) {
            return whole;
        }
        const lead = /^\s*/.exec(list)![0];
        return `${lead}${filedSelectors(list.trim())} {`;
    });

/**
 * Every plain sheet, once Tailwind has written it (listed after it, in the same `pre` group), in dev and in a build alike. A
 * component's own `<style>` is left as written: Vue marks its selectors as that component's by the shape they have.
 */
export const fileSelectors = (): Plugin => ({
    name: `intentic-filed-selectors`,
    enforce: `pre`,
    transform: {
        filter: { id: { include: /\.css(?:$|\?)/, exclude: /[?&](?:vue|raw|url)\b/ } },
        handler: (code) => {
            const filed = filedSheet(code);
            return filed === code ? undefined : { code: filed, map: null };
        },
    },
});
