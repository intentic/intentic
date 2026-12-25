import type { MarkdownDecorator } from "@intentic/ui/markdown";

// WHAT AN APP SAYS IN WORDS, kept to words. Its Markdown went through the sanitizer like any other, which still lets a
// picture, a style and a link through, and each of those can carry what the app read to an address of its choosing. So
// only the marks of prose stay, bare, and a link only to a site its reader allowed.

const PROSE = new Set(
    `P BR WBR HR STRONG B EM I DEL S SUB SUP CODE PRE BLOCKQUOTE UL OL LI H1 H2 H3 H4 H5 H6 TABLE THEAD TBODY TR TH TD A`.split(` `),
);
/** A code block's place in the text (markdown/render.ts), and a list's first number. */
const KEPT = new Set([`data-md-code`, `start`]);

export const appText =
    (sites: readonly string[]): MarkdownDecorator =>
    (fragment) => {
        for (const element of fragment.querySelectorAll(`*`)) {
            const href = element.getAttribute(`href`);
            const isLink = element.tagName === `A`;
            const leads = isLink && href !== null && URL.canParse(href) && sites.includes(new URL(href).origin);
            if (!PROSE.has(element.tagName) || (isLink && !leads)) {
                element.replaceWith(...element.childNodes);
                continue;
            }
            for (const name of element.getAttributeNames()) {
                if (!KEPT.has(name)) {
                    element.removeAttribute(name);
                }
            }
            if (leads) {
                element.setAttribute(`href`, href);
                element.setAttribute(`target`, `_blank`);
                element.setAttribute(`rel`, `noopener noreferrer`);
            }
        }
    };
