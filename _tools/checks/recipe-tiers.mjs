// Recipes own size/tone/state; callers pass named variants and layout classes only. Reject variant overrides and retired recipe names.
// Use ui.chip({ on }) and one selection mark (ui-row-select-on/Row selected), without extra rings, fills or hand-written ui-chip-on.
// SectionHeader owns headers; chip/pill recipes own box and type geometry. Legacy recipes remain only for installed extensions.
// A tag is <StatusBadge>: no hand-written `ui-status-pill`, and no tone wash on a padded word box.
// Exceptions require allow(recipes): <reason> explaining why the geometry belongs to that location.
import { boxOverrides } from "../../_shared/extension-ui/check/kit-decisions.mjs";
import { blank, classWordsOf, tags } from "./lib/templates.mjs";

// The variant prefixes a token may carry (`hover:`, `max-md:`, `group-hover/row:`), stripped before judging.
const bare = (token) =>
    token
        .replace(/^!/u, ``)
        .replace(/^(?:[\w@[\]&>*/-]+:)+/u, ``)
        .replace(/^!/u, ``);
const prefix = (token) => token.slice(0, token.length - bare(token).length);

/** What each recipe owns, as rules over one class token: the variant to use instead. */
const OWNS = {
    iconButton: [
        {
            test: (t) => /^(?:h|w|size)-(?:\d|auto|px|full|fit|\[)/u.test(bare(t)),
            say: `the box is the size variant: \`{ size: "xs" | "sm" | "md" | "lg" | "xl" }\` (20, 24, 28, 32, 40px), \`{ wide: true }\` with words beside the glyph`,
        },
        { test: (t) => /^rounded(?:-|$)/u.test(bare(t)), say: `the radius follows the size variant; a circle is \`{ round: true }\`` },
        {
            test: (t) => /^text-(?:muted|subtle|content|danger)$/u.test(bare(t)) || /^bg-(?:overlay|danger\/\d+)$/u.test(bare(t)),
            say: `ink and fill are the tone and state variants: \`{ tone: "muted" | "subtle" | "danger" }\`, \`{ on: true }\` for pressed, \`{ solid: "soft" | "ink" | "accent" | "danger" }\` for one filled at rest`,
        },
    ],
    textButton: [
        {
            test: (t) => prefix(t) === `` && /^text-(?:2xs|xs|sm)$/u.test(bare(t)),
            say: `the type size is the size variant: \`{ size: "xs" | "sm" | "md" }\``,
        },
        { test: (t) => bare(t).startsWith('gap-'), say: `the gap to an icon steps with the size variant` },
        {
            test: (t) => /^text-(?:muted|subtle|content|link|danger)$/u.test(bare(t)) || /^(?:no-)?underline$/u.test(bare(t)),
            say: `ink and underline are the tone variant: \`{ tone: "link" | "quiet" | "subtle" | "danger" | "warning" | "content" }\``,
        },
        { test: (t) => t === `my-0` || t === `min-h-0`, say: `sitting inside a line of text is \`{ flush: true }\`` },
    ],
    sectionLabel: [
        {
            test: (t) => prefix(t) === `` && /^text-(?:2xs|xs|sm)$/u.test(bare(t)),
            say: `the type size is the size variant: \`{ size: "sm" | "xs" }\``,
        },
        {
            test: (t) => prefix(t) === `` && /^text-(?:muted|subtle|content|danger|warning|success)$/u.test(bare(t)),
            say: `the ink is the tone variant: \`{ tone: "neutral" | "danger" | "warning" | "success" }\``,
        },
    ],
};

// Rule 6: what a chip's or a pill's size owns (lib/kit-decisions.mjs's `boxOverrides`, where its tests read it).
// The characters that end a ternary's condition, read back from its `?`.
const CONDITION_ENDS = new Set(["?", ":", "{", "}", ",", "\n"]);

// What `text.matchAll(/([^?:{},\n]*)\?\s*(`[^`]*`|'[^'\n]*'|"[^"\n]*")/gu)` finds, match for match: a condition, its `?`
// and the literal it picks. Each `?` followed by a literal is found first and its condition read back to the nearest
// end, never past where the last match ended, as that regex's next search begins there.
//
// 2026-11-24: that regex took 1.2 s of this check's 2.2 s. Its leading run, free to start anywhere, backtracks to
// empty and fails at every character of a stretch with no `?`, then starts again one character on: quadratic in each
// stretch. Read back from the `?`, every character is passed at most once.
const ternaryPicks = (text) => {
    const picks = [];
    let ended = 0;
    for (const hit of text.matchAll(/\?\s*(`[^`]*`|'[^'\n]*'|"[^"\n]*")/gu)) {
        let start = hit.index;
        while (start > ended && !CONDITION_ENDS.has(text[start - 1])) {
            start -= 1;
        }
        const end = hit.index + hit[0].length;
        picks.push(Object.assign([text.slice(start, end), text.slice(start, hit.index), hit[1]], { index: start }));
        ended = end;
    }
    return picks;
};

const CHIP_SAYS = `the chip's box is its size variant: \`ui.chip({ size: "sm" | "md" | "lg" })\` (20, 26, 32px), with \`{ lead: true }\` when it opens on a mark and \`{ trail: true }\` when it ends in its own ×; its material is \`{ on: true }\` when lit, \`{ offer: true }\` dashed for what a press would add, \`{ float: true }\` glass over content, and a tone is toneRim()/toneHover()`;
const PILL_SAYS = `the pill's box is the kit's, and the pill itself is retired: a tag is <StatusBadge>`;
OWNS.chip = [{ test: (t) => boxOverrides(`ui-chip ${t}`).words.length > 0, say: CHIP_SAYS }];

// Rule 7: A TAG IS <StatusBadge> (2026-12-20). The pill was spelled four ways (the badge, ~25 hand-written
// `ui-status-pill` spans, `toneWash` word boxes at 16 to 24px, a corner chip's class string), in three radii, three
// weights and two cases, and every one of them looked like the filter chip a reader presses. The tag has no box now:
// the tone's glyph and quiet words, and a plate only for what asks the reader to act. A glyph's disc (`size-*`, no
// padding) and a tinted region keep their wash; a padded word in one is a tag drawn by hand.
const TAG_SAYS = `a tag is <StatusBadge :variant :label> (\`icon\` for the thing's own glyph, \`loud\` for the one that asks the reader to act): no box, the tone's glyph and quiet words`;
const PADDED = /^p[xse]?-/u;

const RETIRED = {
    linkButton: `\`ui.textButton()\` (tone \`link\`, the default)`,
    textAction: `\`ui.textButton({ tone: "quiet" })\``,
    inputSm: `\`ui.input({ size: "sm" })\``,
    inputInline: `\`ui.input({ size: "inline" })\``,
    sectionLabelSm: `<SectionHeader density="dense"> (_editor/ui/src/components/rows/SectionHeader.vue)`,
    sectionLabel: `<Section :label> over what it heads, <RowGroup :label> over rows, or <SectionHeader> for the header alone (_editor/ui/src/components/rows/): the header's size, spacing and neighbours are the kit's`,
};

const HOME = new Set([`_editor/ui/src/lib/ui.ts`, `_editor/ui/src/components/rows/SectionHeader.vue`]);

// Rule 4. A colour of its own on a selected thing: a rule, a ring or a fill.
const SELECTION_EXTRA = /(?:^|\s)(?:[\w@-]+:)*(?:border-(?:primary|link|accent)|ring(?:-\d)?(?:\s|$)|ring-(?:primary|link|accent)|bg-(?:primary|link|accent))[\w./-]*/u;
// A hand tint of the selection's own hue.
const HAND_TINT = /(?:^|[\s`'"])bg-(?:link|primary-\d{3})\/\d+(?=[\s`'"]|$)/u;
// What a condition reads like when it decides that a thing is the picked one.
const PICKED = /select|pick|chosen|active|current/iu;

// The balanced argument list after `ui.name(`, as written; a recipe call never spans an unbalanced string.
const argsAt = (code, open) => {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
        const c = code[i];
        if (c === `(`) {depth++;}
        else if (c === `)` && --depth === 0) {return code.slice(open + 1, i);}
    }
    return ``;
};

// Every class word written inside the arguments' string literals, template literals included; an object literal's
// keys and values (`{ size: "lg" }`) are variants, not classes, so a `{…}` is skipped whole.
const classWords = (args) => {
    const withoutObjects = args.replace(/\{[^{}]*\}/gu, ` `);
    return [...withoutObjects.matchAll(/`([^`]*)`|'([^']*)'|"([^"]*)"/gu)]
        .flatMap((m) => (m[1] ?? m[2] ?? m[3]).replace(/\$\{[^}]*\}/gu, ` `).split(/\s+/u))
        .filter((word) => /^[!a-z@[]/u.test(word));
};

const LITERAL = /`([^`]*)`|'([^'\n]*)'|"([^"\n]*)"/gu;
const wordsIn = (literal) => literal[1] ?? literal[2] ?? literal[3] ?? ``;
const LEGACY_OWNER = { linkButton: `textButton`, textAction: `textButton`, sectionLabelSm: `sectionLabel` };

// A recipe called by its retired name, and a class among a call's arguments that its variants own.
const callFindings = (code) =>
    [...code.matchAll(/\bui\.(\w+)\s*\(/gu)].flatMap((call) => {
        const name = call[1];
        const owner = LEGACY_OWNER[name] ?? name;
        const retired = name in RETIRED ? [`\`ui.${name}()\` is retired in this repository: use ${RETIRED[name]}`] : [];
        const overrides = (OWNS[owner] === undefined ? [] : classWords(argsAt(code, call.index + call[0].length - 1))).flatMap((word) => {
            const rule = OWNS[owner].find((r) => r.test(word));
            return rule === undefined ? [] : [`\`${word}\` overrides what \`ui.${owner}()\` owns: ${rule.say}; pass layout only`];
        });
        return [...retired, ...overrides].map((why) => ({ index: call.index, why }));
    });

// Rule 4: within one class literal, the selected mark and a second colour beside it.
const twiceMarked = (code) =>
    [...code.matchAll(LITERAL)]
        .map((lit) => ({ index: lit.index, words: wordsIn(lit) }))
        .filter(({ words }) => /(?:^|\s)ui-row-select-on(?:\s|$)/u.test(words) && SELECTION_EXTRA.test(words.replace(/(?:^|\s)ui-row-select-on(?=\s|$)/u, ` `)))
        .map(({ index, words }) => ({
            index,
            why: `\`${words.trim()}\` marks a selection twice: \`ui-row-select-on\` is the whole selected mark, in every skin, so a rule, ring or fill beside it is a second one`,
        }));

// Rule 4: a tint of the selection's hue, put on whatever a picked-sounding condition chooses (ternary or object).
// A bound attribute's own quotes are markup, not a string: read the expression inside them, or `:class="{ 'x': on }"`
// is one literal and the tint in it is never seen.
const handTinted = (code) => {
    const bound = code.replace(/(\s(?::|v-bind:)[\w.-]+=)"([^"]*)"/gu, (_, name, value) => `${name} ${value} `);
    const picks = [...ternaryPicks(bound), ...bound.matchAll(/(`[^`]*`|'[^'\n]*'|"[^"\n]*")[ \t]*:[ \t]*([^,}\n]*)/gu)];
    return picks
        .map((pick) => {
            const ternary = pick[0].trimStart().startsWith(pick[1]) && /\?/u.test(pick[0]);
            return { index: pick.index, condition: (ternary ? pick[1] : pick[2]) ?? ``, literal: (ternary ? pick[2] : pick[1]) ?? `` };
        })
        .filter(({ condition, literal }) => PICKED.test(condition) && HAND_TINT.test(literal))
        .map(({ index, literal }) => ({
            index,
            why: `a picked thing tinted by hand (\`${literal.replace(/[`'"]/gu, ``).trim()}\`): the selected mark is \`ui-row-select-on\` (or \`<Row selected>\`, \`ui.chip({ on })\`)`,
        }));
};

const lineIn = (code, index) => code.slice(0, index).split(`\n`).length;

// The first of `findings` per line and `key`, in order: two passes read one site.
const oncePerLine = (code, findings, key = () => ``) => {
    const seen = new Set();
    return findings.filter((finding) => {
        const once = `${lineIn(code, finding.index)} ${key(finding)}`;
        const first = !seen.has(once);
        seen.add(once);
        return first;
    });
};

// Rule 6: a chip's or a pill's box restated, in one class literal or across one tag's `class` and `:class`.
const boxFindings = (code, markup) => {
    // In an SFC the literal pass reads the script only; its markup is the tag pass's, which sees a tag whole.
    const scripted =
        markup === undefined ? code : code.replace(/(^|<\/script>)([\s\S]*?)(<script\b|$)/gu, (_, open, between, close) => open + between.replace(/[^\n]/gu, ` `) + close);
    const literals = [...scripted.matchAll(LITERAL)].map((lit) => ({ index: lit.index, words: wordsIn(lit).replace(/\$\{[^}]*\}/gu, ` `) }));
    // A `ui.chip(…)` call's own arguments are rule 1's; here, the words beside it on the same tag.
    const attributes = (markup ?? []).map(({ attrs, index }) => ({ index, words: classWordsOf(attrs) }));
    const restated = [...literals, ...attributes].flatMap(({ index, words }) => {
        const { kind, words: owned } = boxOverrides(words);
        return owned.map((word) => ({ index, word, why: `\`${word}\` on a ${kind} restates its box: ${kind === `chip` ? CHIP_SAYS : PILL_SAYS}; pass layout and ink only` }));
    });
    return oncePerLine(code, restated, ({ word }) => word).map(({ index, why }) => ({ index, why }));
};

// Rule 7: a tag drawn by hand, as the pill's class or as a tone's wash on a padded box (a call's own class
// arguments, or a tag's static padding beside a bound wash).
const tagFindings = (code, markup) => {
    const pills = [...code.matchAll(/(?<![\w-])ui-status-pill(?:-md|-inline)?(?![\w-])/gu)].map((pill) => ({ index: pill.index, why: `\`${pill[0]}\` draws a tag by hand: ${TAG_SAYS}` }));
    const padded = (words) => words.some((word) => PADDED.test(bare(word)));
    const calls = [...code.matchAll(/\btoneWash\s*\(/gu)].filter((call) => padded(classWords(argsAt(code, call.index + call[0].length - 1))));
    const washed = (markup ?? []).filter(({ attrs }) => /\btoneWash\s*\(/u.test(attrs) && padded((/(?:^|\s)class="([^"]*)"/u.exec(attrs)?.[1] ?? ``).split(/\s+/u)));
    const why = `a tone's wash on a padded box is a tag drawn by hand: ${TAG_SAYS}; a glyph's disc (\`size-*\`, no padding) or a region keeps its wash`;
    return oncePerLine(code, [...pills, ...[...calls, ...washed].map(({ index }) => ({ index, why }))]);
};

const recipeFindings = (source, path, { code }) => {
    const markup = path.endsWith(`.vue`) ? [...tags(blank(source))] : undefined;
    const lit = [...code.matchAll(/(?<![\w-])ui-chip-on(?![\w-])/gu)].map(({ index }) => ({
        index,
        why: `\`ui-chip-on\` written by hand: the lit chip is \`ui.chip({ on: selected })\`, so its state is a variant rather than a ternary per call site`,
    }));
    return [...callFindings(code), ...twiceMarked(code), ...handTinted(code), ...boxFindings(code, markup), ...tagFindings(code, markup), ...lit];
};

export const rules = [
    {
        id: "recipes",
        subjects: (path) =>
            /^_(?:editor|extensions)\/.*\.(?:vue|ts|mts)$/u.test(path) && !HOME.has(path) && !/\.(?:test|spec)\.ts$/u.test(path) && !path.includes(`/dist/`),
        tagged: /\.vue$/u,
        comments: `markup`,
        find: recipeFindings,
        heading: `a kit recipe outside its tiers. A recipe's variant is chosen by name; a call site passes layout only`,
    },
];
