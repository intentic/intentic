// WHAT OPENS AND SHUTS IN PLACE ON THE BOARD IS A <Fold> (_editor/ui/src/components/rows/Fold.vue), which holds the press,
// the chevron and the one motion they all have. Drawn by hand each time, a fold was a press over a `v-if`: on 2026-12-31 a
// group of cards seemed to move, by a fade that was the cards' own, "Can wait" and "Routines" beside it snapped, and in all
// of them what stood below jumped. The kit keeps the motion itself to itself, so what is left to ask for here is the press.
//
// What this reads: in the board's templates, an element that says itself whether it is open (`aria-expanded`), and the
// other two ways to draw a fold, <details> and the settings' <DisclosureRow>. One that also says `aria-haspopup` opens a
// menu or a dialog over the page, which moves as those do.
import { tags } from "./lib/templates.mjs";

const BOARD = /^_editor\/web\/src\/(?:features\/(?:agents\/(?:away|board|metrics)|asks)|parts\/fleet)\/.*\.vue$/u;
const SAYS_OPEN = /(?:^|\s)(?::|v-bind:)?aria-expanded(?=[\s=]|$)/u;
const OPENS_OVER = /(?:^|\s)(?::|v-bind:)?aria-haspopup(?=[\s=]|$)/u;
const OTHER_FOLDS = new Set([`details`, `DisclosureRow`]);

export const rules = [
    {
        id: `folds`,
        subjects: (path) => BOARD.test(path),
        comments: `template`,
        tagged: /\.vue$/u,
        find: (_text, _path, { code }) =>
            [...tags(code)]
                .filter(({ closing, name, attrs }) => !closing && (OTHER_FOLDS.has(name) || (SAYS_OPEN.test(attrs) && !OPENS_OVER.test(attrs))))
                .map(({ index, name }) => ({ index, why: `<${name}> folds on its own` })),
        heading:
            "A fold on the board drawn by hand (use <Fold> from @intentic/ui: its `#head` is the line pressed, its default slot what is there now, and a press that is no line over its rows binds the slot's `press`; one that is no fold says why in an `allow(folds): <reason>` comment above it)",
    },
];
