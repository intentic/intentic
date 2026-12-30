import { tv } from "tailwind-variants";
import { type Tone, toneDot, toneFill, toneHover, toneInk, tonePlate, toneWash } from "./tone.js";

// tv() recipes merge caller classes last with twMerge so layout overrides win; choose size, tone and state by variant.
// recipe-tiers.mjs enforces that choice. Repository calls use ui.iconButton({ size: "lg", tone: "danger" }, "shrink-0").
// Keep ui.iconButton("shrink-0") support: installed extensions call the host's recipes against older kit declarations.
// Public variant types stay explicit so published declarations do not depend on tailwind-variants' types.

// The action button is <Button>, in four tiers and two sizes (Button.vue, primeng.css); no other `button*` recipe
// exists. Not <Button> at all: `ui.iconButton()` (bare glyph), `ui.textButton()` (a line of text that acts: a link
// that navigates, or a quieter action in place), `ui.menuRow()` (a line of a panel or a menu), `ui.value()` (a value
// edited where it is read), `ui.chip()` (state, not rank), `ui.overlayChip()` (floats on content).
//
// WHAT ONLY SAYS has a role too: `ui.dot()` a state as a mark, `ui.disc()` a glyph on its ground, `ui.token()` a name or
// a value quoted in a line, `ui.output()` a machine's words verbatim, `ui.region()` a part of the page in a tone. A
// sentence for the reader is <Notice>, a tag <StatusBadge>, a surface <Card>, what floats `.ui-panel` or `.ui-glass`.
// An element that draws one of these for itself fails the `drawn-roles` check (2026-12-30).

export type ClassArg = string | false | null | undefined;

/** Every recipe's call shape: variants first (optional), then the caller's layout classes. */
export type Recipe<V> = (variants?: V | ClassArg, ...classes: ClassArg[]) => string;

// The shared disabled state for chrome-less controls: there is no fill to dim at rest.
const OFF = `disabled:cursor-default disabled:text-subtle disabled:hover:text-subtle`;

const recipe =
    <V extends object>(build: (props: V & { class?: ClassArg[] }) => string): Recipe<V> =>
    (first, ...rest) =>
        typeof first === `object` && first !== null
            ? build({ ...first, class: rest })
            : build({ class: [first, ...rest] } as V & { class: ClassArg[] });

// ── ICON BUTTON ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface IconButtonVariants {
    /** `xs` 20px (a mark inside a line), `sm` 24px (default: a row's or a header's glyph), `md` 28px (a toolbar), `lg`
     *  32px (a pane's own header, a card's corner), `xl` 40px (a rail or a phone bar's tile). Radius follows the size. */
    size?: `xs` | `sm` | `md` | `lg` | `xl`;
    /** `muted` (default) and `subtle` are how loud it is at rest; `danger` is destructive: neutral at rest, danger under
     *  the pointer, so a row of glyphs doesn't shout until you reach for the one that deletes. */
    tone?: `muted` | `subtle` | `danger`;
    /** A circle rather than a rounded square: an avatar's menu, a floating close. */
    round?: boolean;
    /** Pressed: the panel it opens is open, the mode it toggles is on. */
    on?: boolean;
    /** Lies on content (a picture, a pane's corner) rather than in a bar: frosted glass under the glyph. */
    float?: boolean;
    /** A word, a count or a time beside the glyph: as tall as its size, as wide as what it says. */
    wide?: boolean;
    /** Filled at rest, for one that stands on no bar: `soft` a quiet plate, and for a thing going on `ink` turned over
     *  (muted), `accent` going out (a camera on), `danger` ending it (hang up, stop). */
    solid?: `soft` | `ink` | `accent` | `danger`;
}

// `touch-target` grows the hit area to 44px on a coarse pointer while the drawn box stays the size's.
const iconButtonRecipe = tv({
    base: [
        `touch-target flex shrink-0 cursor-pointer items-center justify-center transition-colors`,
        `hover:bg-overlay hover:text-content active:bg-overlay active:text-content`,
        `${OFF} disabled:hover:bg-transparent`,
    ],
    variants: {
        size: {
            xs: `h-5 w-5 rounded`,
            sm: `h-6 w-6 rounded-md`,
            md: `h-7 w-7 rounded-md`,
            lg: `h-8 w-8 rounded-md`,
            xl: `h-10 w-10 rounded-lg`,
        },
        tone: {
            muted: `text-muted`,
            subtle: `text-subtle`,
            danger: [`text-muted`, toneHover(`danger`)],
        },
        round: { true: `rounded-full` },
        // On stands on the plate every pick stands on (utilities.css, `.ui-picked`), its glyph in the accent.
        on: { true: `ui-picked text-link` },
        float: { true: `ui-glass` },
        wide: { true: `w-auto gap-1.5 px-1.5` },
        solid: {
            soft: `bg-content/8 text-content`,
            ink: `bg-content text-canvas hover:bg-content/85 hover:text-canvas active:bg-content/85 active:text-canvas`,
            accent: `bg-primary-fill text-fill-content hover:bg-primary-fill-hover hover:text-fill-content active:bg-primary-fill-hover active:text-fill-content`,
            danger: `bg-danger-fill text-fill-content hover:bg-danger-fill hover:text-fill-content hover:brightness-110 active:bg-danger-fill active:text-fill-content`,
        },
    },
    defaultVariants: { size: `sm`, tone: `muted` },
});

/** A bare glyph that acts. */
const iconButton: Recipe<IconButtonVariants> = recipe((props: IconButtonVariants & { class?: ClassArg[] }) => iconButtonRecipe(props));

// ── TEXT BUTTON ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface TextButtonVariants {
    /** `link` (default) navigates and underlines under the pointer; `quiet` and `subtle` act in place and come forward
     *  under it; `danger` is a destructive word in a line ("Remove"), `warning` the way out of what the line warns of,
     *  `content` a thing's own name, which opens it. */
    tone?: `link` | `quiet` | `subtle` | `danger` | `warning` | `content`;
    /** `sm` (default) 12px, `xs` 11px for a dense surface, `md` 14px beside a page's own prose. The gap to an icon steps
     *  with it. */
    size?: `xs` | `sm` | `md`;
    /** Sits inside a line of text: no 36px tap-target growth, so it doesn't push the line apart. */
    flush?: boolean;
    /** A word or two of a sentence: it runs on with the words round it, in their size unless it names its own. */
    inline?: boolean;
    /** Underlined at rest, where its ink is the line's own and nothing else says it can be pressed. */
    dotted?: boolean;
}

// 36px tap target via negative margin, so the line it sits in keeps its height; `w-fit`, not `self-start` (which
// centres, not shrink-wraps, in a row).
const textButtonRecipe = tv({
    base: [`-my-1.5 flex min-h-9 w-fit cursor-pointer items-center text-left transition-colors`, OFF],
    variants: {
        tone: {
            link: `text-link hover:underline active:underline disabled:hover:no-underline`,
            quiet: `text-muted hover:text-content active:text-content`,
            subtle: `text-subtle hover:text-content active:text-content`,
            danger: `text-danger hover:underline active:underline disabled:hover:no-underline`,
            warning: `text-warning hover:underline active:underline disabled:hover:no-underline`,
            content: `text-content hover:underline active:underline disabled:hover:no-underline`,
        },
        size: {
            md: `gap-1.5 text-sm`,
            sm: `gap-1.5 text-xs`,
            xs: `gap-1 text-2xs`,
            inherit: `gap-1 text-[length:inherit]`,
        },
        flush: { true: `my-0 min-h-0` },
        inline: { true: `touch-target my-0 inline min-h-0` },
        dotted: { true: `underline decoration-dotted underline-offset-2` },
    },
    defaultVariants: { tone: `link`, size: `sm` },
});

/** A line of text that acts. */
const textButton: Recipe<TextButtonVariants> = recipe((props: TextButtonVariants & { class?: ClassArg[] }) =>
    textButtonRecipe({ ...props, size: props.size ?? (props.inline === true ? `inherit` : `sm`) }),
);

/** @deprecated `ui.textButton()`; kept because installed extensions call it through the host. */
const linkButton = (...classes: ClassArg[]): string => textButtonRecipe({ tone: `link`, class: classes });
/** @deprecated `ui.textButton({ tone: "quiet" })`; kept because installed extensions call it through the host. */
const textAction = (...classes: ClassArg[]): string => textButtonRecipe({ tone: `quiet`, class: classes });

// ── FIELD ─────────────────────────────────────────────────────────────────────────────────────────────────────────

// The text field is `ui-field-box`, in three variants; nothing else.
// - `md` (default): the framed 38px field, for a page, dialog, settings card or standalone filter.
// - `sm`: the framed 26px field for a dense surface (a row's cluster, a toolbar), matching the button's `size="small"`.
// - `inline`: replaces text in place (a title being renamed, a tab, a tree node); no rim, takes the surrounding font.
// - `.field-bare` (a class, not a variant): the field whose frame belongs to a parent wrapper (the chat composer, a
//   SearchBar); the wrapper answers `:focus-within` for the whole assembly.
// A call site passes layout and content classes only (width, flex, margin, `resize-y`, `font-mono`), never padding,
// text size, radius, fill or a focus rule. A field's focus ring never paints outside
// its own box: an outward ring gets clipped by any `overflow: hidden`/`auto` ancestor.

export interface InputVariants {
    size?: `md` | `sm` | `inline`;
}

const inputRecipe = tv({
    base: `ui-field-box`,
    variants: { size: { md: ``, sm: `ui-field-sm`, inline: `ui-field-inline` } },
    defaultVariants: { size: `md` },
});

const input: Recipe<InputVariants> = recipe((props: InputVariants & { class?: ClassArg[] }) => inputRecipe(props));
/** @deprecated `ui.input({ size: "sm" })`; kept because installed extensions call it through the host. */
const inputSm = (...classes: ClassArg[]): string => inputRecipe({ size: `sm`, class: classes });
/** @deprecated `ui.input({ size: "inline" })`; kept because installed extensions call it through the host. */
const inputInline = (...classes: ClassArg[]): string => inputRecipe({ size: `inline`, class: classes });

// ── PLACEHOLDERS ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Dashed-border "nothing here yet" placeholder. Its padding is the caller's: it sits in spaces of every height. */
const emptyStateRecipe = tv({ base: `rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-muted` });
const emptyState: Recipe<object> = recipe((props: { class?: ClassArg[] }) => emptyStateRecipe(props));

// Clickable dashed affordance ("add one", "show the rest"); `emptyState` above is its passive counterpart. Carries the
// hover itself (dash firms up, text comes forward) so it reads as a control; geometry beyond the radius is the caller's,
// since it stands in for whatever it would add (a row, a card, a rail tile).
const addTileRecipe = tv({
    base: [
        `ui-off inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dashed border-line`,
        `text-xs text-muted transition-colors hover:border-line-strong hover:text-content active:border-line-strong active:text-content`,
    ],
});
const addTile: Recipe<object> = recipe((props: { class?: ClassArg[] }) => addTileRecipe(props));

// ── CHIPS ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ChipVariants {
    /** Lit: the filter is applied, the option is the chosen one. */
    on?: boolean;
    /** Not there yet, and a press would add it: a dashed rim round nothing, until the pointer brings the sheet. */
    offer?: boolean;
    /** Lies on content (a diff, a page, a picture) rather than in a toolbar: frosted glass with a drop. */
    float?: boolean;
    /** `sm` 20px (a viewer toolbar's toggle, a token in a field), `md` 26px (default: the dense
     *  control's height, as `<Button size="small">` and the `sm` field), `lg` 32px (a phone bar's filter, a chip floating
     *  over content, a pane's main control). */
    size?: `sm` | `md` | `lg`;
    /** Opens on a mark (an avatar, a face, a glyph plate): the start padding follows the chip's curve. */
    lead?: boolean;
    /** Ends in its own small button (a token's ×): the end padding follows the chip's curve. */
    trail?: boolean;
}

// Chips carry state; buttons carry actions. `.ui-chip` keeps its CSS (utilities.css): the coarse-pointer target is an
// `::after`, and its lit hover has to outrank its resting one. The recipe is how a template asks for it, so the lit
// state is a variant rather than forty ternaries each spelling `ui-chip-on`.
// The sizes and the material are decided in utilities.css, beside the pill's; a call site passes layout and ink only
// (`recipes` check).
const chipRecipe = tv({
    base: `ui-chip`,
    variants: {
        on: { true: `ui-chip-on` },
        offer: { true: `ui-chip-offer` },
        float: { true: `ui-chip-float` },
        size: { sm: `ui-chip-sm`, md: ``, lg: `ui-chip-lg` },
        lead: { true: `ui-chip-lead` },
        trail: { true: `ui-chip-trail` },
    },
    defaultVariants: { size: `md` },
});
const chip: Recipe<ChipVariants> = recipe((props: ChipVariants & { class?: ClassArg[] }) => chipRecipe(props));

// Labelled affordance floating on content (a code block's Copy chip), sized by what it sits on, not the button scale.
// Not a <Button>, since it isn't ranked against anything; keeps chrome at rest since it overlays text.
const overlayChipRecipe = tv({
    base: [
        `touch-target inline-flex cursor-pointer items-baseline gap-1.5 rounded-md border border-line px-2 py-0.5`,
        `text-2xs text-muted transition-colors hover:border-line-strong hover:text-content active:border-line-strong active:text-content`,
        OFF,
    ],
});
const overlayChip: Recipe<object> = recipe((props: { class?: ClassArg[] }) => overlayChipRecipe(props));

// ── A LINE OF A PANEL, A VALUE ────────────────────────────────────────────────────────────────────────────────────

export interface MenuRowVariants {
    /** `sm` (default) 24px, a <ContextMenu>'s own row; `md` 28px, where a glyph or a face leads it; `lg` 36px in 14px
     *  type, a sheet's or a page's. On a touch screen every size is a finger's 44px. */
    size?: `sm` | `md` | `lg`;
    /** `danger` removes something; `muted` is a way on ("Show all") beside the choices themselves. */
    tone?: `content` | `muted` | `danger`;
    /** The one that is chosen: it stands on the plate. */
    on?: boolean;
}

// The wash, the press, the focus ring and the plate are `.ui-row-select`'s (utilities.css), so a line in a popover
// answers the pointer as a <Row>, a <Picker>'s option and a <ContextMenu>'s row do. Before it, 60 panels each drew one,
// in two washes and nine paddings.
const menuRowRecipe = tv({
    base: `ui-row-select ui-off flex w-full min-w-0 items-center text-left pointer-coarse:min-h-11 pointer-coarse:text-sm`,
    variants: {
        size: {
            sm: `gap-2 rounded-md px-2 py-1 text-xs`,
            md: `gap-2.5 rounded-md px-2 py-1.5 text-xs`,
            lg: `gap-3 rounded-lg px-3 py-2 text-sm`,
        },
        tone: {
            content: `text-content`,
            muted: `text-muted hover:text-content`,
            danger: [`text-danger`, toneHover(`danger`)],
        },
        on: { true: `ui-row-select-on` },
    },
    defaultVariants: { size: `sm`, tone: `content` },
});

/** A line of a panel or a menu that acts, or is the pick. A field's own options are <Picker>, a right-click's <ContextMenu>. */
const menuRow: Recipe<MenuRowVariants> = recipe((props: MenuRowVariants & { class?: ClassArg[] }) => menuRowRecipe(props));

// Its text stands where it would without the press: the wash reaches past it on both sides.
const valueRecipe = tv({
    base: `ui-row-select touch-target -mx-2 flex min-w-0 flex-col items-start rounded-md px-2 py-1 text-left`,
});

/** A value read where it is changed: no box at rest, and the press opens its editor. */
const value: Recipe<object> = recipe((props: { class?: ClassArg[] }) => valueRecipe(props));

// ── MARKS ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DotVariants {
    /** What the state means. Left out, the dot takes the ink it stands in. */
    tone?: Tone;
    /** `xs` 4px (between words, in a calendar's day), `sm` 6px (default: a row's or a tab's state), `md` 8px (a legend's
     *  or a check's), `lg` 10px (on a face or a tile). */
    size?: `xs` | `sm` | `md` | `lg`;
    /** Nothing there yet, or nothing known: an empty ring. */
    hollow?: boolean;
    /** Happening now: it breathes. */
    live?: boolean;
    /** Laid on a corner of something: cut out of it by a ring of the ground they both stand on. */
    cut?: `canvas` | `card`;
}

const dotRecipe = tv({
    base: `inline-block shrink-0 rounded-full`,
    variants: {
        size: { xs: `size-1`, sm: `size-1.5`, md: `size-2`, lg: `size-2.5` },
        tone: {
            success: toneDot(`success`),
            warning: toneDot(`warning`),
            danger: toneDot(`danger`),
            info: toneDot(`info`),
            neutral: toneDot(`neutral`),
            primary: toneDot(`primary`),
            ink: `bg-current`,
        },
        hollow: { true: `border border-line-strong bg-transparent` },
        live: { true: `ui-dot-live` },
        cut: { canvas: `ring-2 ring-canvas`, card: `ring-2 ring-card` },
    },
    defaultVariants: { size: `sm`, tone: `ink` },
});

/** A state as a mark, beside the words that say it or with a name of its own (`role="img"`). */
const dot: Recipe<DotVariants> = recipe((props: DotVariants & { class?: ClassArg[] }) => dotRecipe(props));

export interface DiscVariants {
    tone?: Tone;
    /** The icon button's ladder, and one under and over it: 16, 20, 24 (default), 28, 32, 40, 48px. The glyph follows. */
    size?: `2xs` | `xs` | `sm` | `md` | `lg` | `xl` | `2xl`;
    /** The tone painted rather than washed: it answers something (done, missed). */
    solid?: boolean;
    /** A rounded square: a thing's mark (a computer, a workflow) rather than a state's. */
    square?: boolean;
    /** Lies on a picture or a film (a play mark): the same dark ground in every look, as `.ui-caption` has for words. */
    film?: boolean;
    /** Laid on a corner of something (a face, a tile), or on the wallpaper: opaque, ringed so it stands off what is under it. */
    plate?: boolean;
}

const TONES = { success: ``, warning: ``, danger: ``, info: ``, neutral: ``, primary: `` } as const satisfies Record<Tone, string>;
const discRecipe = tv({
    base: `grid shrink-0 place-items-center leading-none`,
    variants: {
        tone: TONES,
        size: {
            "2xs": `size-4 text-3xs`,
            xs: `size-5 text-2xs`,
            sm: `size-6 text-xs`,
            md: `size-7 text-xs`,
            lg: `size-8 text-sm`,
            xl: `size-10 text-base`,
            "2xl": `size-12 text-lg`,
        },
        square: { true: `rounded-lg`, false: `rounded-full` },
    },
    defaultVariants: { size: `sm`, square: false },
});

/** A glyph on its ground: the state or the thing a row, a card or a dialog opens on. */
const disc: Recipe<DiscVariants> = recipe(({ tone = `neutral`, solid = false, film = false, plate = false, ...props }: DiscVariants & { class?: ClassArg[] }) => {
    const ground = film ? `bg-black/60 text-white` : plate ? toneInk(tone, `bg-card ring-1 ring-line-subtle`) : solid ? tonePlate(tone) : toneWash(tone);
    return discRecipe({ ...props, class: [ground, ...(props.class ?? [])] });
});

// ── QUOTED ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface TokenVariants {
    /** `muted` (default) is a detail of the line; `content` is what the line is about. */
    tone?: `muted` | `content`;
    /** Words rather than something typed: a kind, a language, a place. The app's face, not the terminal's. */
    words?: boolean;
}

const tokenRecipe = tv({
    base: `rounded bg-content/6 px-1.5 py-0.5 text-2xs`,
    variants: {
        tone: { muted: `text-muted`, content: `text-content` },
        words: { true: ``, false: `font-mono` },
    },
    defaultVariants: { tone: `muted`, words: false },
});

/** A name or a value quoted in a line: a command, a path, an id. A state is <StatusBadge>, a key `<kbd class="ui-keycap">`. */
const token: Recipe<TokenVariants> = recipe((props: TokenVariants & { class?: ClassArg[] }) => tokenRecipe(props));

// A machine's words on the page's own ground, so they read as quoted rather than said. Its height is the caller's.
const outputRecipe = tv({
    base: `overflow-auto rounded-lg bg-canvas px-3 py-2 font-mono text-2xs leading-relaxed break-words whitespace-pre-wrap text-content`,
});

/** What a machine printed, verbatim: a log's tail, a refusal, a record to copy. Code in a language is <Code>. */
const output: Recipe<object> = recipe((props: { class?: ClassArg[] }) => outputRecipe(props));

export interface RegionVariants {
    tone?: Tone;
    /** `md` (default) inside a card or a list; `lg` a part of a page by itself. */
    size?: `md` | `lg`;
}

const regionRecipe = tv({
    variants: { tone: TONES, size: { md: `rounded-lg px-3 py-2 text-xs`, lg: `rounded-xl px-4 py-3 text-sm` } },
    defaultVariants: { size: `md` },
});

/** A part of a page that belongs to a state and holds more than its sentence: rows, a form, a choice. A sentence with at
 *  most a button beside it is <Notice>. */
const region: Recipe<RegionVariants> = recipe(({ tone = `neutral`, ...props }: RegionVariants & { class?: ClassArg[] }) =>
    regionRecipe({ ...props, class: [toneFill(tone, `soft`), `text-content`, ...(props.class ?? [])] }),
);

// ── LABELS AND TABS ───────────────────────────────────────────────────────────────────────────────────────────────

export interface SectionLabelVariants {
    /** `sm` (default) 12px over a page's or a card's group; `xs` 11px on a dense surface (a status bar's panel, a
     *  rail's group, a group inside a card). */
    size?: `sm` | `xs`;
    /** `neutral` (default); a group that IS a state ("FAILED", "NEEDS YOU") heads itself in that state's ink. */
    tone?: `neutral` | `danger` | `warning` | `success`;
}

/** The section header's look, drawn by <SectionHeader> (and so by <Section>, <RowGroup> and <NavRail>), whose tier picks
 *  the size. In this repository nothing else calls it (`recipe-tiers.mjs`): a header styled by hand at a call site is
 *  how counts, captions, bands and per-view spacing kept coming back. Kept on `ui` for installed extensions.
 *  QUIET TYPE (2026-12-03): sentence case in the muted ink, at a size that reads without tracking, so a column of
 *  sections reads as names over their rows rather than as tracked capitals shouting over them. */
const sectionLabelRecipe = tv({
    base: `ui-section-label font-semibold`,
    variants: {
        size: { sm: `text-[0.8125rem]/4`, xs: `text-2xs` },
        tone: { neutral: `text-muted`, danger: `text-danger`, warning: `text-warning`, success: `text-success` },
    },
    defaultVariants: { size: `sm`, tone: `neutral` },
});
const sectionLabel: Recipe<SectionLabelVariants> = recipe((props: SectionLabelVariants & { class?: ClassArg[] }) => sectionLabelRecipe(props));
/** @deprecated `ui.sectionLabel({ size: "xs" })`; kept because installed extensions call it through the host. */
const sectionLabelSm = (...classes: ClassArg[]): string => sectionLabelRecipe({ size: `xs`, class: classes });

export interface TabVariants {
    active?: boolean;
}

// One tab in a row that says which view a column or a pane is showing (the workspace's file strip,
// `SegmentedControl variant="underline"`). The inactive tab carries a TRANSPARENT rule of the same weight, so moving
// the selection shifts nothing. Ink and rule carry the state, never WEIGHT: a bolder label is a wider label, so the
// tabs beside it would move by a pixel every time the selection does. Fill and separators belong to the strip.
const tabRecipe = tv({
    base: `cursor-pointer border-b-2 transition-colors`,
    variants: {
        active: {
            true: `border-b-primary-500 text-content`,
            false: `border-b-transparent text-muted hover:text-content active:text-content`,
        },
    },
    defaultVariants: { active: false },
});

/** `ui.tab(active, ...classes)`, the shape extensions were given; `ui.tab({ active }, ...classes)` reads the same. */
const tab = (active: boolean | TabVariants, ...classes: ClassArg[]): string =>
    tabRecipe({ active: typeof active === `boolean` ? active : (active.active ?? false), class: classes });

// The line a row of tabs stands on: a hairline at the strip's foot that the selected tab's rule covers, so the strip
// reads as the top edge of the part it switches rather than as loose words above it, and the unselected labels read as
// tabs rather than as text. A box-shadow, not a border: it takes no room, so a tab seated on the strip's foot draws its
// rule OVER the line instead of a pixel above it. `SegmentedControl variant="underline"` draws it under its own tabs; a
// host that runs the line wider than its tabs (a toolbar holding the strip and a control beside it) puts it on itself
// and seats the tabs on its foot, with no bottom padding between.
const tabStripRecipe = tv({ base: `shadow-[inset_0_-1px_0_var(--color-line-subtle)]` });
const tabStrip = (...classes: ClassArg[]): string => tabStripRecipe({ class: classes });

export const ui = {
    iconButton,
    textButton,
    linkButton,
    textAction,
    input,
    inputSm,
    inputInline,
    emptyState,
    addTile,
    chip,
    overlayChip,
    menuRow,
    value,
    dot,
    disc,
    token,
    output,
    region,
    sectionLabel,
    sectionLabelSm,
    tab,
    tabStrip,
};
