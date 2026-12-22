// CSS read rule by rule, without a parser, for the checks that judge a declaration by the selector it sits under.

// Comments blanked, not cut, so an index stays the real file's line number.
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ` `));

/** The stylesheets a file holds, as `{ css, offset }`: the file itself, or each `<style>` block of a component or a page. */
export const stylesOf = (path, text) =>
    path.endsWith(`.css`)
        ? [{ css: text, offset: 0 }]
        : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((block) => ({ css: block[1], offset: block.index + block[0].indexOf(block[1]) }));

/**
 * Every rule of a stylesheet, as `{ selector, body, index }`, `index` in the file. CSS nests (`@layer`, media queries,
 * `&`); one flat pass over `selector { declarations }` matches only the innermost blocks, the level a thing is styled at.
 */
export const cssRules = ({ css, offset }) =>
    [...withoutComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((rule) => ({
        selector: rule[1].trim().replace(/\s+/g, ` `),
        body: rule[2],
        index: offset + rule.index + rule[1].length,
    }));
