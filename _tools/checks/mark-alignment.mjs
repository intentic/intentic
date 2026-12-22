// A mark beside text is placed by one rule, never by an offset typed at the call site, which is right only for the one
// size it was typed at.
// - The site: `.mark` (_site/site/src/styles/global.css), sized to `1lh` and centered on the line's own leading; no
//   flexbox alignment gets this right at every wrap. Refuses a vertical offset on a mark written anywhere else.
// - The editor and its extensions: `<Icon>`, whose `.ui-icon` (_editor/ui/src/styles/utilities.css, "GLYPHS BESIDE
//   WORDS") centres on the capitals of the words it labels: in a centred row by the faces' own metrics, inline and in a
//   baseline row from their baseline, and, leading an `items-start` line, on that line's first row. Refuses a vertical offset on an
//   `<Icon>`, a glyph-led line whose first words state a type size the line itself does not, and an `inline-flex` box led
//   by a glyph on a line of words, which sits on that line by the glyph's bottom edge (the kit's `glyphFindings`,
//   _shared/extension-ui/check/kit-decisions.mjs, where its tests read it).
// Rendered geometry is checked separately, in a browser: the site's by check-alignment.mjs, the editor's in the nightly by
// _tools/e2e/alignment/glyphs.mts.
import { glyphFindings } from "../../_shared/extension-ui/check/kit-decisions.mjs";
import { cssRules, stylesOf } from "./lib/css-rules.mjs";
import { blank, located } from "./lib/templates.mjs";

// Where the site's marks live; the editor draws icons through a different system, whose glyphs its own templates hold.
// Only stylesheets and markup are read: the rest of the site's sources are mostly its images.
const SITE = /^_site\/site\/src\/.*\.(?:css|astro|vue|html)$/;
const EDITOR = /^_(?:editor|extensions)\/.*\.vue$/;

// A class naming one of the house marks, or the wrapper component that places them.
const MARK_IN_MARKUP = /<(?:Lotus|Lozenge|Bullet|Point)\b|class(?::list)?=["'{][^"'}]*\b(?:mark|lotus|lozenge|point)\b/;
// Utilities that move a box vertically; `self-*` counts too, since it re-opts out of the centering rule.
const VERTICAL_UTILITY =
    /(?:^|[\s"'{[])-?(?:mt|mb|pt|pb|top|translate-y)-[\w./[\]-]+|(?:^|[\s"'{[])self-(?:start|end|center|baseline|stretch)/;

// A selector reaching a mark: the drawings, the wrapper, the row, or any caller-invented `…-mark`.
const MARK_SELECTOR = /\.(?:lotus|lozenge|mark|point)\b|\.[\w-]*-mark\b/;
// Properties that decide where a box sits on the line.
const VERTICAL_PROPERTY = /^\s*(margin-top|margin-block-start|padding-top|padding-block-start|top|inset-block-start|vertical-align|align-self|margin|inset)\s*:\s*([^;]+);/gm;
// Counts only when `transform` actually translates vertically; a rotation (the FAQ tick opening) doesn't.
const VERTICAL_TRANSFORM = /^\s*transform\s*:\s*[^;]*translate(?:Y|3d)?\(/m;
// Selectors allowed to place a mark:
// `.mark`, `.point` the primitive itself
// `.lockup .lotus` the wordmark lockup, where the flower aligns on the letters (a type metric), not the line box
const ALLOWED = new Set([`.mark`, `.point`, `.lockup .lotus`]);
// Values that place nothing: a reset, or the zero a shorthand carries.
const INERT = /^(0|0px|0rem|auto|none|inherit|initial|unset|revert|baseline)$/;

// What one rule of a stylesheet says about a mark's place on its line.
const misplacedBy = ({ selector, body, index }) => {
    if (!MARK_SELECTOR.test(selector) || ALLOWED.has(selector)) {
        return [];
    }
    const nudges = [...body.matchAll(VERTICAL_PROPERTY)]
        .map(([, property, value]) => ({ property, value: value.trim() }))
        .filter(({ property, value }) => !INERT.test(value) && !(property === `margin` && /^0\s|^0$/.test(value)))
        .map(({ property, value }) => ({
            index,
            why: `\`${selector}\` sets \`${property}: ${value}\` — a mark's vertical place is \`.mark\`'s to compute, not a rule's to state`,
        }));
    return VERTICAL_TRANSFORM.test(body)
        ? [...nudges, { index, why: `\`${selector}\` translates a mark vertically: use \`.mark\` (or \`.lockup\`, for the wordmark) instead` }]
        : nudges;
};

// The template: a mark and a vertical utility in the same tag.
const nudgedTags = (text) =>
    text.split(`\n`).flatMap((line, at) =>
        MARK_IN_MARKUP.test(line) && VERTICAL_UTILITY.test(line)
            ? [{ line: at + 1, why: `a vertical offset on a mark: \`<Bullet>\` / \`<Point>\` place it on the line already, and a nudge here is right only for the type size it was typed at` }]
            : [],
    );

const siteMarks = (text, path) => [...(path.endsWith(`.css`) ? [] : nudgedTags(text)), ...stylesOf(path, text).flatMap(cssRules).flatMap(misplacedBy)];

export const rules = [
    {
        id: "marks",
        subjects: (path) => SITE.test(path) || EDITOR.test(path),
        allow: false,
        find: (text, path) => (SITE.test(path) ? siteMarks(text, path) : glyphFindings(path, blank(text)).map(located)),
        heading: `a mark placed by hand. On the site the rule is \`.mark\` in _site/site/src/styles/global.css (Bullet.astro, Point.astro); in the editor it is \`.ui-icon\` in _editor/ui/src/styles/utilities.css`,
    },
];
