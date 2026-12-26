import { tv } from "tailwind-variants";
import { ui } from "../../lib/ui.js";

/* SegmentedControl's two parts, the track and an option, as one recipe with slots: its four axes (variant, stretch,
   size, selected) used to be a nested ternary in the template, and a nested ternary is where a combination nobody
   drew goes unnoticed. The underline variant's option is `ui.tab()`, which owns the tab everywhere else too. */
export const segmented = tv({
    slots: {
        track: `flex items-center`,
        option: `cursor-pointer transition-colors`,
    },
    variants: {
        // - pills: a MODE, a FILTER or a VALUE: the same content shown another way (Preview | Source), narrowed
        //   (All | On | Off), or a setting picked (3 | 7 | 30 days). A control among controls, in a toolbar or a row.
        // - underline: PARTS: the switch between pages that hold different things (Jobs | Instructions | Tools),
        //   standing on its own line as the heading of the part under it. No fill, no radius and no inset: the tabs sit
        //   flush with whatever hosts them, so a tab's label lines up with the left edge of whatever is stacked under
        //   it. The strip stands on `ui.tabStrip()`'s hairline, which the selected tab's rule covers. `gap-4`, because
        //   with nothing boxing a tab, the space beside it is all that separates the two. One line, always: tabs that
        //   outgrow it SCROLL (the open one kept in view, SegmentedControl.vue) rather than wrap, since a wrapped row
        //   leaves the first line's rule floating over the second, under no line at all.
        // - title: a column's NAME that switches, in its segment of the window's top bar (`.view-header`): the open part is
        //   the bar's title, in the type every name in the bar takes (13px, regular, as the chat's title), at full
        //   ink, and the others are quieter words beside it (the Workspace's Files | Changes). No rule and no line: an
        //   underline here stood on the bar's own line and turned the bar into a tab strip (2026-11-23). One line,
        //   scrolling like tabs where it outgrows it.
        variant: {
            pills: { option: `rounded-md font-medium` },
            underline: { track: ui.tabStrip(`scrollbar-none items-end gap-4 overflow-x-auto`) },
            title: { track: `scrollbar-none gap-3.5 overflow-x-auto`, option: `touch-target shrink-0 whitespace-nowrap text-[0.8125rem]` },
        },
        // Full-width, thumb-height track for a task step on a narrow screen (pills only).
        stretch: { true: {}, false: {} },
        size: { sm: {}, xs: {} },
        active: { true: {}, false: {} },
        // Lets the row, not a pill, break when options overflow; off by default since a toolbar row is fixed-height.
        // Pills only: an underline row scrolls instead (above).
        wrap: { true: {}, false: {} },
    },
    compoundVariants: [
        // Under a finger a pill is 44px of target, so its lines stand that far apart: closer, a press on one line picked the other's.
        { variant: `pills`, wrap: true, class: { track: `flex-wrap gap-y-1 pointer-coarse:gap-y-4` } },
        // The picked pill stands on the plate every pick stands on (utilities.css, `.ui-segment-on`).
        { variant: `pills`, active: true, class: { option: `ui-segment-on` } },
        { variant: `pills`, active: false, class: { option: `text-muted hover:text-content` } },
        { variant: `title`, active: true, class: { option: `text-content` } },
        { variant: `title`, active: false, class: { option: `text-subtle hover:text-content` } },
        // A compact pill is ONE line, always. It rides fixed-height toolbar rows (.view-header is 2.25rem), so a pill
        // that breaks doesn't merely look wrong: it stands taller than the bar holding it and than every bar beside it.
        // Nowrap also fixes the cause rather than the symptom: an unbreakable pill's min-content IS its full width, so
        // the flex row can no longer squeeze it narrower than its own label and chip. Only the compact pill takes
        // `touch-target`: the stretch track is already ≥36px and its pills sit edge to edge inside a bordered box, so
        // an overlay reaching 44px would spill past that border and over the pill beside it.
        { variant: `pills`, stretch: false, class: { track: `gap-0.5`, option: `touch-target whitespace-nowrap py-0.5 text-2xs` } },
        { variant: `pills`, stretch: false, size: `sm`, class: { option: `px-2.5` } },
        { variant: `pills`, stretch: false, size: `xs`, class: { option: `px-1.5` } },
        // The stretch variant keeps wrapping: it owns a full-width track with room to grow, and its labels are sentences.
        // Words first, then whole pills: five kinds of trigger on a phone stood past the track and off the screen.
        {
            variant: `pills`,
            stretch: true,
            class: { track: `w-full flex-wrap gap-1 rounded-lg border border-line bg-canvas`, option: `flex flex-1 items-center justify-center text-center` },
        },
        { variant: `pills`, stretch: true, size: `sm`, class: { track: `p-1`, option: `min-h-9 px-2 text-xs` } },
        { variant: `pills`, stretch: true, size: `xs`, class: { track: `p-0.5`, option: `min-h-6 px-1.5 text-2xs` } },
    ],
    defaultVariants: { variant: `pills`, stretch: false, size: `sm`, active: false },
});
