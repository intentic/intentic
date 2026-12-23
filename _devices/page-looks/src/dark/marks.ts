import type { Change } from "./declarations.js";

// COLOURS WRITTEN ON THE ELEMENTS THEMSELVES (`style="color: #333"`, `<td bgcolor>`, `<path fill>`). The elements are not
// touched: a page that saves what it shows, as a mail being written does, would save our colours with it. A rule finds them
// by what they say instead, one for each thing said, however many elements say it.

const quoted = (text: string): string => `"${text.replaceAll(`\\`, `\\\\`).replaceAll(`"`, `\\"`).replaceAll(`\n`, `\\a `)}"`;

/** The declarations of a `style` attribute as they are written in it. */
export const declarationsIn = (attribute: string): string[] => {
    const found: string[] = [];
    let from = 0;
    let depth = 0;
    let quote = ``;
    for (let at = 0; at <= attribute.length; at += 1) {
        const char = attribute[at] ?? `;`;
        if (quote !== ``) {
            quote = char === quote ? `` : quote;
        } else if (char === `"` || char === `'`) {
            quote = char;
        } else if (char === `(`) {
            depth += 1;
        } else if (char === `)`) {
            depth -= 1;
        } else if (char === `;` && depth <= 0) {
            found.push(attribute.slice(from, at).trim());
            from = at + 1;
        }
    }
    return found.filter((declaration) => declaration.includes(`:`));
};

/** Finds an element whose `style` holds `declaration` whole: `color:#fff` is not found in `background-color:#fff`, nor in
 *  `color:#ffffff`. */
export const holding = (declaration: string): string => {
    const starts = [`[style^=${quoted(declaration)}]`, ...[`;`, ` `, `\n`, `\t`].map((before) => `[style*=${quoted(before + declaration)}]`)];
    const ends = [`[style$=${quoted(declaration)}]`, ...[`;`, ` `, `\n`].map((after) => `[style*=${quoted(declaration + after)}]`)];
    return `[style]:is(${starts.join(`,`)}):is(${ends.join(`,`)})`;
};

/** As the page's own attribute counts: less than any rule of its stylesheets. */
export const saying = (attribute: string, value: string): string => `:where([${attribute}=${quoted(value)}])`;

export const ruleFor = (selector: string, changes: readonly Change[], important: boolean): string =>
    `${selector}{${changes.map(({ property, value, priority }) => `${property}:${value}${important || priority !== `` ? `!important` : ``}`).join(`;`)}}`;
