// ONE LOOK PER ROLE. A dot that says a state, a disc behind a mark, a row of a menu, a link in a line, a panel that floats,
// a card: each is drawn once, in the kit (`ui.*` in _editor/ui/src/lib/ui.ts, a class of its styles, or a component), and
// a caller says which role a thing plays. Classes that spell such a look out look right the day they are written and are
// then left behind by every change to the kit's own, since nothing ties them to it: 160 dots, 90 toned boxes and 38
// floating panels had come apart that way by 2026-12-30.
//
// What this reads is one class list at a time, static or a literal in a binding or a script, and only the shapes that are
// one of the roles beyond doubt. A miniature inside an explainer's figure is a picture of a control and is not judged.
import { tags } from "./lib/templates.mjs";

const SURFACES = /^_editor\/(?:web|ui|desktop-app)\/src\/.*\.(?:vue|ts)$/u;
const DRAWS_THEM = /(?:\.test\.ts|\/lib\/(?:ui|tone)\.ts|\/forms\/(?:Checkbox|ToggleSwitch)\.vue|\/explainerAtoms\.ts|\/components\/hint\/.*|(?:Explainer|Figure|DeadEndPicture)\.vue|\/DesignKit\w*\.vue)$/u;

const SMALL = /^(?:size|h|w)-(?:1|1\.5|2|2\.5)$/u;
const DISC = /^size-(?:4|4\.5|5|6|7|8|9|10|11|12)$/u;
const FILL = /^bg-(?!clip|none|transparent|linear|gradient|\[)/u;
const LINK_INK = /^text-(?:accent|link|muted|subtle|primary-\d+)$/u;
const BOXED = /^(?:rounded(?:-|$)|bg-|border(?:-|$)|size-|h-\d|p[xy]?-)/u;
const CORNERS = /^rounded-(?:lg|xl|2xl)$/u;

// A surface the kit draws already, whatever else is written beside it.
const SURFACED = /^ui-(?:card|glass|panel|field-shell)$/u;

const has = (words, pattern) => words.some((word) => pattern.test(word));
const holds = (words, ...every) => every.every((word) => words.includes(word));
const centred = (words) => holds(words, `place-items-center`) || holds(words, `items-center`, `justify-center`);

/** Each role: whether one list of classes draws it by hand, and what to write instead. */
const ROLES = [
    {
        by: (words) => holds(words, `rounded-full`) && words.filter((word) => SMALL.test(word)).length === (has(words, /^size-/u) ? 1 : 2) && has(words, FILL),
        say: "a dot: `ui.dot({ tone, size })`, with `live` for one that pulses",
    },
    {
        by: (words) => holds(words, `rounded-full`) && has(words, DISC) && centred(words) && (has(words, FILL) || words.includes(`border`)),
        say: "a disc behind a mark: `ui.disc({ tone, size })`, `solid` for a filled one, `film` over a picture",
    },
    {
        by: (words) => holds(words, `w-full`, `text-left`, `hover:bg-overlay`) && has(words, /^rounded(?:-|$)/u) && !has(words, SURFACED) && !words.includes(`border`),
        say: "a row of a menu or a list of picks: `ui.menuRow({ size, tone, on })`",
    },
    {
        by: (words) => has(words, LINK_INK) && words.includes(`hover:underline`) && !has(words, BOXED),
        say: "a link among words: `ui.textButton({ tone, size })`, `inline` inside a sentence, `dotted` for one underlined at rest",
    },
    {
        by: (words) => has(words, /^shadow-(?:lg|xl|2xl)$/u) && has(words, /^rounded(?:-|$)/u) && has(words, /^bg-(?:card|canvas|overlay)$/u) && !has(words, SURFACED),
        say: "a panel that floats: `ui-panel` (opaque) or `ui-glass`, or an <AnchoredOverlay>, whose surface it is",
    },
    {
        by: (words) => holds(words, `bg-card`, `shadow-sm`) && has(words, CORNERS),
        say: "a card: `ui-card`, with `ui-card-press` when the whole of it is one press, or <Card>",
    },
    {
        by: (words) => has(words, /^(?:hover|active|group-hover(?:\/\w+)?):bg-(?:content|overlay)\/\d+$/u),
        say: "the pointer's wash at a strength of its own: `hover:bg-overlay` is the one wash, and it lies over whatever fill the thing has",
    },
    {
        by: (words) => holds(words, `rounded-full`, `overflow-hidden`) && has(words, /^h-(?:0\.5|1|1\.5|2)$/u) && has(words, FILL),
        say: "a bar that fills: <Meter>",
    },
];

// Every class list a file writes: a `class` attribute, and each literal of a binding or a script, its `${…}` read as a gap.
// A literal ends on its line, so a tick the walk pairs wrongly (a template inside a template) costs that line and no more.
const LISTS = /(?<![\w:-])class="([^"]*)"|`((?:[^`$\n]|\$(?!\{)|\$\{[^`{}\n]*\})*)`|'([^'\n]*)'/gu;
const CLASSES = /^[\w@:[\]()/.,%&>*!#+=~-]+$/u;
const listsOf = (code) =>
    [...code.matchAll(LISTS)].map((match) => ({
        index: match.index,
        words: (match[1] ?? match[2] ?? match[3] ?? ``)
            .replace(/\$\{[^}]*\}/gu, ` `)
            .split(/\s+/u)
            .filter((word) => CLASSES.test(word)),
    }));

const drawnIn = (code) =>
    listsOf(code).flatMap(({ index, words }) => {
        const role = words.length < 2 && !words[0]?.includes(`:bg-`) ? undefined : ROLES.find(({ by }) => by(words));
        return role === undefined ? [] : [{ index, why: role.say }];
    });

const NATIVE = {
    checkbox: "a tick box: <Checkbox>, or <ToggleSwitch> for a setting that acts at once",
    radio: "one answer of a few: <ChoiceRows>, or <SegmentedControl> for a view",
};
const QUIET_WORDS = "a word that acts: `ui.textButton({ tone: \"quiet\" | \"subtle\", size })`";

// What only the tag tells: a native box, and a press of bare words that come forward under the pointer.
const taggedIn = (code) =>
    [...tags(code)].flatMap(({ name, index, attrs }) => {
        const type = name === `input` ? /\stype="(checkbox|radio)"/u.exec(attrs)?.[1] : undefined;
        const words = name === `button` ? (/(?<![\w:-])class="([^"]*)"/u.exec(attrs)?.[1] ?? ``).split(/\s+/u) : [];
        const quiet = has(words, LINK_INK) && words.includes(`hover:text-content`) && !has(words, BOXED) && !has(words, /^hover:bg-/u);
        return type !== undefined ? [{ index, why: NATIVE[type] }] : quiet ? [{ index, why: QUIET_WORDS }] : [];
    });

export const rules = [
    {
        id: "drawn-roles",
        subjects: (path) => SURFACES.test(path) && !DRAWS_THEM.test(path),
        comments: `markup`,
        tagged: /\.vue$/u,
        idle: true,
        sort: true,
        find: (_text, path, { code }) => [...drawnIn(code), ...(path.endsWith(`.vue`) ? taggedIn(code) : [])],
        heading:
            "A role the kit draws, spelled out by hand (use what it names, so the next change to the kit reaches it; a thing that only looks like one says what it is in an `allow(drawn-roles): <reason>` comment above it)",
    },
];
