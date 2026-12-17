#!/usr/bin/env node
// A mark beside text is placed by one rule, never by an offset typed at the call site, which is right only for the one
// size it was typed at.
// - The site: `.mark` (_site/site/src/styles/global.css), sized to `1lh` and centered on the line's own leading; no
//   flexbox alignment gets this right at every wrap. Refuses a vertical offset on a mark written anywhere else.
// - The editor and its extensions: `<Icon>`, whose `.ui-icon` (_editor/ui/src/styles/utilities.css, "GLYPHS BESIDE
//   WORDS") centres on the capitals of the words it labels, from their baseline, inline and in a baseline row, and,
//   leading an `items-start` line, on that line's first row from the line's own height. Refuses a vertical offset on an
//   `<Icon>`, a glyph-led line whose first words state a type size the line itself does not, and an `inline-flex` box led
//   by a glyph on a line of words, which sits on that line by the glyph's bottom edge (the kit's `glyphFindings`,
//   _shared/extension-ui/check/kit-decisions.mjs, where its tests read it).
// Rendered geometry is checked separately, in a browser: the site's by check-alignment.mjs, the editor's by
// _tools/e2e/alignment/glyphs.mts.
import { readFileSync } from "node:fs";
import { repoRoot } from "../constants/src/node.mjs";
import { glyphFindings } from "../../_shared/extension-ui/check/kit-decisions.mjs";
import { subjectFiles } from "./lib/repo.mjs";
import { blank, templatesUnder } from "./lib/templates.mjs";

const root = repoRoot(import.meta.url);

// Where the marks live; the editor draws icons through a different system, not covered here.
const ROOTS = [`_site/site/src`];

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
const VERTICAL_TRANSFORM = /^\s*transform\s*:\s*[^;]*translate(?:Y|3d)?\(/gm;
// Selectors allowed to place a mark:
// `.mark`, `.point` the primitive itself
// `.lockup .lotus` the wordmark lockup, where the flower aligns on the letters (a type metric), not the line box
const ALLOWED = new Set([`.mark`, `.point`, `.lockup .lotus`]);
// Values that place nothing: a reset, or the zero a shorthand carries.
const INERT = /^(0|0px|0rem|auto|none|inherit|initial|unset|revert|baseline)$/;

const tracked = subjectFiles(...ROOTS);

const findings = [];
const lineAt = (source, index) => source.slice(0, index).split(`\n`).length;

// Comments blanked, not cut, so an index stays the real file's line number.
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ` `));

// CSS nests (`@layer`, media queries, `&`); one flat pass over `selector { declarations }` matches only the innermost
// blocks, the level a mark is actually styled at.
const rules = function* (css) {
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        yield { selector: rule[1].trim().replace(/\s+/g, ` `), body: rule[2], index: rule.index + rule[1].length };
    }
};

const scanCss = (path, css, offset = 0) => {
    for (const { selector, body, index } of rules(withoutComments(css))) {
        if (!MARK_SELECTOR.test(selector) || ALLOWED.has(selector)) {
            continue;
        }
        const at = `${path}:${lineAt(css, index + offset)}`;
        for (const [, property, value] of body.matchAll(VERTICAL_PROPERTY)) {
            if (INERT.test(value.trim()) || (property === `margin` && /^0\s|^0$/.test(value.trim()))) {
                continue;
            }
            findings.push({
                at,
                why: `\`${selector}\` sets \`${property}: ${value.trim()}\` — a mark's vertical place is \`.mark\`'s to compute, not a rule's to state`,
            });
        }
        if (VERTICAL_TRANSFORM.test(body)) {
            findings.push({ at, why: `\`${selector}\` translates a mark vertically: use \`.mark\` (or \`.lockup\`, for the wordmark) instead` });
        }
    }
};

// Only stylesheets and markup are read: the site's sources are mostly its images, 46 of them at 2 MB each, which were
// decoded as text and dropped, half a second of this check (2026-11-24).
for (const path of tracked.filter((file) => /\.(css|astro|vue|html)$/.test(file))) {
    const source = readFileSync(`${root}/${path}`, `utf8`);
    if (path.endsWith(`.css`)) {
        scanCss(path, source);
        continue;
    }
    // The template: a mark and a vertical utility in the same tag.
    for (const [i, line] of source.split(`\n`).entries()) {
        if (MARK_IN_MARKUP.test(line) && VERTICAL_UTILITY.test(line)) {
            findings.push({
                at: `${path}:${i + 1}`,
                why: `a vertical offset on a mark: \`<Bullet>\` / \`<Point>\` place it on the line already, and a nudge here is right only for the type size it was typed at`,
            });
        }
    }
    // The component's own stylesheet, by the same rules as a global one.
    for (const block of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
        scanCss(path, block[1], block.index + block[0].indexOf(block[1]));
    }
}

// The editor's glyphs.
const editor = templatesUnder(`_editor`, `_extensions`);
for (const path of editor) {
    findings.push(...glyphFindings(path, blank(readFileSync(`${root}/${path}`, `utf8`))));
}

if (findings.length > 0) {
    for (const { at, why } of findings) {
        console.error(`${at}  ${why}`);
    }
    console.error(
        `\n${findings.length} hand-placed mark(s). On the site the rule is \`.mark\` in _site/site/src/styles/global.css (Bullet.astro, Point.astro); in the editor it is \`.ui-icon\` in _editor/ui/src/styles/utilities.css.`,
    );
    process.exit(1);
}

console.log(
    `${tracked.length} site files and ${editor.length} editor templates: every mark beside text is placed by \`.mark\` or \`.ui-icon\`, and the only vertical offset is the wordmark lockup's`,
);
