// Enforces the app's one field system (`ui-field-box`, in three variants and two sizes): no hand-styled
// `<input>`/`<textarea>`, one focus state (primeng.css), no ring painted outside the border box, and no call site
// restating a framed field's own geometry. Exceptions: `<!-- allow(inputs): <reason> -->` above the element.
import { blank, classWordsOf, tags } from "./lib/templates.mjs";

// What counts as what.

/** Design system field classes, spelled as a class or through a `ui.*` recipe. */
const ON_SYSTEM = /(?:^|\s)(?:ui-field-box|ui-field-shell|field-bare)(?:\s|$)|\bui\.input(?:Sm|Inline)?\s*\(/u;
// Variants whose box belongs to the caller; `ui-field-shell` is a frame, not a control.
const CALLER_GEOMETRY = /(?:^|\s)(?:field-bare|ui-field-inline|ui-field-shell)(?:\s|$)|\bui\.inputInline\s*\(|\bui\.input\s*\(\s*\{[^}]*\bsize:\s*[`'"]?\s*inline/u;
/** An element that IS a field, or is the box drawn around one. Scopes the focus rules off buttons and rows. */
const FIELDISH = /(?:^|\s)(?:ui-field-box|ui-field-shell|ui-field-lit|ui-field-inline|field-bare)(?:\s|$)/u;

/** `type=` values that are a different control entirely, not a text field. */
const NOT_A_FIELD = new Set([`checkbox`, `radio`, `range`, `color`, `file`, `hidden`, `submit`, `reset`, `button`, `image`]);

/** A focus state written at a call site; there is exactly one, and it lives in primeng.css. */
const HAND_FOCUS = /(?:^|\s)!?(?:[\w@-]+:)*focus(?:-visible|-within)?:(?:border-|ring|bg-|shadow-|outline-)[\w./[\]()-]*/u;
/** Focus suppressed with nothing put back. */
const BARE_OUTLINE_NONE = /(?:^|\s)!?(?:[\w@-]+:)*outline-none(?:\s|$)/u;
/** A focus ring drawn outside the border box, not inside it. */
const OUTWARD_RING = /(?:^|\s)!?(?:[\w@-]+:)*(?:ring(?:-[\w./[\]()-]+)?|outline-offset-(?!0(?:\s|$))[\w.[\]-]+)(?:\s|$)/u;
/** Geometry the variant owns. Side padding is excluded: `pl-*` is room for an adornment only the caller sees. */
const FIELD_GEOMETRY =
    /(?:^|\s)!?(?:[\w@-]+:)*!?(?:p[xytb]?-[\w.[\]/]+|h-\d[\w.[\]/]*(?![\w-])|rounded(?:-[\w[\]./]+)?|border(?:-[\w[\]./]+)?|bg-[\w[\]./-]+|text-(?:4xs|3xs|2xs|xs|sm|base|lg|xl)(?![\w-]))(?:\s|$)/u;
/** A type size that is not a step on the scale. */
const ARBITRARY_TEXT = /(?:^|\s)!?(?:[\w@-]+:)*text-\[[^\]]+\]/u;
/** Spellings the design system retired. */
const RETIRED = /(?:^|\s)ui-field-input-error(?:\s|$)/u;

// What each token of a class list that `pattern` matches, said together: waiving one should not require waiving the whole
// class list.
const tokensOf = (classes, pattern) =>
    classes
        .split(` `)
        .filter((c) => pattern.test(` ${c} `))
        .join(` `);

// What a field, or a box drawn around one, says of itself: each answers what is wrong with its classes, or undefined.
const FIELD_RULES = [
    // ── 2 · a focus state written by hand
    (classes) => {
        const focus = classes.match(HAND_FOCUS);
        return focus === null
            ? undefined
            : `\`${focus[0].trim()}\` is a focus state written at a call site: there is one, in primeng.css, and it is the axis this sweep was about — 9 answers across 128 fields, the commonest of them identical to the same field's hover`;
    },
    (classes) =>
        BARE_OUTLINE_NONE.test(classes)
            ? `\`outline-none\` throws away the browser's focus ring and puts nothing back: the field classes already replace it with a rim and an inset ring, so this only removes the indicator on the one control that always owes one`
            : undefined,
    // ── 3 · a ring that paints outside the border box
    (classes) => {
        const outward = classes.match(OUTWARD_RING);
        return outward === null
            ? undefined
            : `\`${outward[0].trim()}\` paints outside the border box, so it covers whatever sits beside it in a tight row and is CLIPPED by any ancestor with \`overflow: hidden|auto\` — a scroll pane, a rounded card, a dialog body. A field's focus state is drawn inward (\`--ui-field-focus-inset\`, tokens.css)`;
    },
    // ── 4/5 · geometry and type the variant owns
    (classes) => {
        const geometry = CALLER_GEOMETRY.test(classes) ? `` : tokensOf(classes, FIELD_GEOMETRY);
        return geometry === ``
            ? undefined
            : `\`${geometry}\` restates geometry the field owns: pick the size (\`ui.input()\` at 38px, \`ui.inputSm()\` at 26px) and keep only layout here — a width, \`flex-1\`, \`min-w-0\`, a margin, \`pl-*\` for an icon's room, \`font-mono\`, \`resize-y\``;
    },
    (classes) => {
        const arbitrary = CALLER_GEOMETRY.test(classes) ? `` : tokensOf(classes, ARBITRARY_TEXT);
        return arbitrary === ``
            ? undefined
            : `\`${arbitrary}\` is a type size off the scale: use a step, which is also the only kind of size that can be promised to an extension bundle`;
    },
    // ── 6 · a spelling the design system retired
    (classes) =>
        RETIRED.test(classes)
            ? `\`ui-field-input-error\` is retired: \`ui-field-error-box\` re-points the rim and focus tokens instead of winning an \`!important\` fight over one border, so an invalid field that is also focused shows one state rather than two`
            : undefined,
];

// Whether a tag is a text field on screen. A dynamic `:type` is always one of the text kinds here; a hidden or sr-only
// input is not on screen.
const isField = (name, attrs, classes) => {
    const type = /\btype="([^"]*)"/u.exec(attrs)?.[1] ?? (name === `textarea` ? `textarea` : `text`);
    const typed = (name === `input` || name === `textarea`) && !NOT_A_FIELD.has(type);
    return typed && !/(?:^|\s)sr-only(?:\s|$)/u.test(classes) && !/(?:^|\s)hidden(?:\s|$)/u.test(attrs);
};

// No tag-stack tracking here: every rule is about one element's own classes, so the walk stays flat.
const inputFindings = (source) =>
    [...tags(blank(source))]
        .filter(({ closing }) => closing !== `/`)
        .flatMap(({ name, attrs, index }) => {
            const classes = classWordsOf(attrs);
            const field = isField(name, attrs, classes);
            // ── 1 · a field that never joined the design system
            const unjoined =
                field && !ON_SYSTEM.test(classes)
                    ? `<${name}> is a field wearing none of the design system's: use \`ui.input()\` / \`ui.inputSm()\` for a framed one, \`ui.inputInline()\` where it replaces a line of text, or \`field-bare\` inside a \`ui-field-shell\` when the box around it draws the frame`
                    : undefined;
            // The rest apply only to fields and the boxes drawn around them, not buttons or rows.
            const whys = [unjoined, ...(field || FIELDISH.test(classes) ? FIELD_RULES.map((rule) => rule(classes)) : [])];
            return whys.filter((why) => why !== undefined).map((why) => ({ index, why }));
        });

export const rules = [
    {
        id: "inputs",
        subjects: (path) => /^_(?:editor|extensions)\//u.test(path) && path.endsWith(`.vue`),
        tagged: /\.vue$/u,
        find: inputFindings,
        heading: `a field outside the input tiers. The app has one field: \`ui-field-box\`, in three variants and two sizes, and its focus state never paints outside its own box`,
    },
];
