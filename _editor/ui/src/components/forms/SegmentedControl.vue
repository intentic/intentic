<!-- SegmentedControl: one of a few exclusive options. Pills pick how a surface is shown, a filter or a short value whose words say it all (Preview/Source, Simple/Advanced, All/Mine, Linux/Windows); an answer that changes how something behaves and needs a line of what it means, on a surface that is that question (Full control/Observe on a computer's card, Hands-off/Hands-on in its dialog), is <ChoiceRows>, never pills, or it looks the same as the view switch beside it. On a settings page of row groups the same kind of answer is these pills in a row's control, the pick's line as the row's description (Comfort/Secure, Off/Watch/On). `variant="underline"` is tabs, which switch between the parts of a page or pane (Jobs/Instructions/Tools); `variant="title"` is a column's name in the top bar that switches (Files/Changes). A number after a label says how many are there and is quiet; only a `tone` puts it on the plate, which says something there waits for a person. -->
<script setup lang="ts" generic="T extends string">
import type { IconName } from "../../icons/iconSets.js";
import { useDevice } from "../../composables/useDevice.js";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ui } from "../../lib/ui.js";
import { segmented } from "./segmented.js";
import { type CountBadgeTone, countBadgeInk, countBadgePlate, countBadgeText, PLATE_MARK_INK, plateMark, platesItself } from "../feedback/countBadge.js";
import { tipText } from "../../lib/tipText.js";
import type { TooltipValue } from "../../lib/tooltip.js";
import { useAgentControl } from "../../composables/agentControls.js";
import { usePlateGlide } from "../../motion/plate.js";
import { isStaged } from "../../motion/stage.js";
import { turn } from "../../motion/turn.js";

const {
    options,
    size = `sm`,
    variant = `pills`,
    stretch = false,
    wrap = false,
    menuOpen = false,
    turns = undefined,
} = defineProps<{
    // - badge: a number after the label, how many the option holds; hidden at 0/undefined
    // - mark: an icon there instead of the number, where the size does not matter; wins over badge
    // - markSpin: turns that icon, for work happening right now
    // - tone: what the badge or mark counts WAITS FOR A PERSON, and how badly. It alone draws the plate the rail's tiles
    //   wear for the same thing; without one the number is an inventory (31 installed) in quiet ink. A plate on every tab
    //   said "look here" about lists that asked nothing, and the reader learned to pass over the ones that did (2026-12-28)
    // - title/markTitle: hover label via v-tooltip, always on the pill, never the chip; markTitle wins with a mark
    // - icon: glyph before the label, for options with a glyph vocabulary defined elsewhere; never replaces it
    // - hue: identity accent as a dot before the label, for an option that stands for a PERSON rather than a view;
    //   the caller passes the number so the hue stays one rule in the app (identityHue) rather than two
    // - detail: quiet words after the label that belong to the choice ("Send again · at 21:00"): when it happens, not what it is
    // - menu: the choice has a detail of its own to change. While it is the picked one it wears a chevron and pressing it
    //   again asks for that (`menu`, with the pill to anchor to); `menuOpen` says whether what it opened stands. Unpicked it
    //   is a plain choice, so one press never both picks and opens
    // - disabled: drawn and named but not pickable, for a choice this reader may not make; its title says why. Marked
    //   `aria-disabled` rather than `disabled`, so the hover card that says why still opens on it
    // - readonly: lets a shared preset (`as const`) spread straight into `options` without copying
    options: readonly {
        label: string;
        value: T;
        icon?: IconName;
        hue?: number;
        title?: TooltipValue;
        badge?: number;
        mark?: IconName;
        markSpin?: boolean;
        tone?: Exclude<CountBadgeTone, `neutral`>;
        markTitle?: TooltipValue;
        detail?: string;
        menu?: boolean;
        disabled?: boolean;
    }[];
    // Whether what the picked `menu` option opened stands open, for that pill's `aria-expanded`.
    menuOpen?: boolean;
    // sm: viewer toggles; xs: cramped rows (e.g. the workspace filter bar).
    size?: `sm` | `xs`;
    // Which one is a question of what the options ARE, not of how the control looks beside its neighbours:
    // - pills: the same content another way (Preview | Source, List | Calendar), narrowed (All | On | Off), or a
    //   value picked (Light | Dark, 3 | 7 | 30 days). A control among controls.
    // - underline: parts that hold different things, each a page of its own (Jobs | Instructions | Tools, Installed |
    //   Browse, one sheet of a workbook). On its own line above the part it opens, where it is that part's heading:
    //   a page whose sections were pills drew its navigation exactly like the settings inside them. The one exception
    //   is a phone's top bar, where two parts are switched by the segmented thumb that platform draws there (the
    //   workspace's Files | Changes, an agent's Chat | Changes).
    // - title: parts too, where they name a column in its segment of the window's top bar: the open one is the bar's
    //   title and the others quieter words beside it, with no rule to stand on the bar's own line (segmented.ts). A
    //   count is a plain number after its word there, and a mark the glyph alone, never a plate.
    // `stretch` is a pills-only shape; underline sizes itself to its labels, since a tab reads as a heading.
    variant?: `pills` | `underline` | `title`;
    // Full-width, thumb-height track for a task step on a narrow screen; compact is a mouse control elsewhere.
    stretch?: boolean;
    // Lets the row, not a pill, break when options overflow; off by default since a toolbar row is fixed-height.
    // Pills only: underline tabs stay on one line and scroll, keeping the open one in view.
    wrap?: boolean;
    // Whether a press turns what stood under the strip into what it opens: tabs do, each being a page of its own. Put what
    // they open on a <Stage :at> of the same value: it costs nothing then, and without one the whole window is turned
    // (../../motion/turn.ts). For pills it is said where they switch a whole page over (Simple | Advanced), not where they set a value.
    turns?: boolean;
}>();

const model = defineModel<T>({ required: true });
const emit = defineEmits<{ menu: [value: T, pill: HTMLElement] }>();
const track = ref<HTMLElement>();
const tabStop = computed(() => Math.max(0, options.findIndex((option) => option.value === model.value)));

// One tab stop per group. Arrow keys skip disabled options and wrap; Home and End land on the first/last enabled option.
const navigate = (event: KeyboardEvent, index: number): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || options.length === 0) {
        return;
    }
    const count = options.length;
    let target: number | undefined;
    if (event.key === `ArrowRight` || event.key === `ArrowLeft`) {
        const step = event.key === `ArrowRight` ? 1 : -1;
        for (let offset = 1; offset <= count; offset += 1) {
            const candidate = (index + step * offset + count) % count;
            if (options[candidate]?.disabled !== true) {
                target = candidate;
                break;
            }
        }
    } else if (event.key === `Home`) {
        const first = options.findIndex((option) => option.disabled !== true);
        if (first >= 0) {
            target = first;
        }
    } else if (event.key === `End`) {
        for (let at = count - 1; at >= 0; at -= 1) {
            if (options[at]?.disabled !== true) {
                target = at;
                break;
            }
        }
    } else {
        return;
    }
    event.preventDefault();
    const option = target === undefined ? undefined : options[target];
    if (option === undefined || target === undefined) {
        return;
    }
    model.value = option.value;
    track.value?.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)[target]?.focus();
};

// A dev build's agent reads the options and selects one as a press would (composables/agentControls.ts). Its name is the
// `aria-label` a caller sets on the strip, when it sets one; the choices tell the unnamed ones apart.
useAgentControl({
    kind: `segmented`,
    element: () => track.value,
    state: () => ({ value: model.value, chosen: options.find((option) => option.value === model.value)?.label ?? null }),
    choices: () => options.map((option) => ({ value: option.value, label: option.label, disabled: option.disabled === true })),
    actions: () => ({
        select: {
            takes: `choice`,
            run: (choice) => {
                const option = options.find((each) => each.value === choice.value);
                if (option !== undefined && option.disabled !== true) {
                    model.value = option.value;
                }
            },
        },
    }),
});

// Derived from the device, not a prop, so a coarse pointer is served everywhere without a call site opting in. The
// pill leaves it to `touch-target`'s CSS overlay; the underline tab reads this and grows for real (see below).
const { coarse } = useDevice();

// Accessible name folds the hover hint (and any visible count badge) in, since a phone never sees the tooltip; always
// prefixed with the visible label, absent when there's no hint.
const nameOf = (option: { label: string; detail?: string; badge?: number; title?: TooltipValue; markTitle?: TooltipValue; mark?: unknown }): string | undefined => {
    const hint = tipText(option.mark === undefined ? option.title : (option.markTitle ?? option.title));
    if (hint === undefined) {
        return undefined;
    }
    const count = option.mark === undefined && option.badge !== undefined && option.badge > 0 ? ` (${countBadgeText(option.badge)})` : ``;
    return `${option.label}${option.detail === undefined ? `` : ` ${option.detail}`}${count} · ${hint}`;
};

// A press picks; on the picked option that has a menu it asks for it instead.
const opens = (option: { value: T; menu?: boolean }): boolean => option.menu === true && model.value === option.value;
const press = (option: { value: T; menu?: boolean; disabled?: boolean }, event: MouseEvent): void => {
    if (option.disabled === true) {
        return;
    }
    if (opens(option) && event.currentTarget instanceof HTMLElement) {
        emit(`menu`, option.value, event.currentTarget);
        return;
    }
    // Not from the arrow keys (`navigate`): walked tab by tab, each is there in the frame its key is pressed.
    // A part on a <Stage> gives way there; any other needs the whole window turned for it.
    if (model.value !== option.value && (turns ?? variant !== `pills`) && !isStaged(model.value)) {
        void turn(() => {
            model.value = option.value;
        });
        return;
    }
    model.value = option.value;
};
usePlateGlide(track, () => variant === `pills`);

// Square-ish at one digit and a lozenge past that, like the rail's; `tabular-nums` so a ticking count doesn't
// shuffle the pill's width under the pointer. Sized a step below the label (3xs, 1.35em ⇒ 13.5px) so it sits INSIDE
// the pill's 16px line box: at the label's own size it filled that box edge to edge and read as a second control
// rather than a count on one. The rail's is bigger because it floats in a tile's corner, owing no line its height.
// `shrink-0` keeps the plate round in a tab the strip is squeezing.
const PLATE = `ml-1.5 inline-flex h-[1.35em] shrink-0 items-center self-center justify-center rounded-full text-3xs font-semibold leading-none tabular-nums`;
const CHIP = `${PLATE} min-w-[1.35em] px-[0.3em]`;
// A mark's plate is square and unpadded, so its symbol sits on the centre instead of where the padding left it.
const MARK_CHIP = `${PLATE} w-[1.35em]`;
// What a tab or pill holds (glyph, label, count) is one row on the label's baseline, for the quiet count: a number no
// larger than its label. The plate and the hue dot centre on the row (`self-center`). A block, not `inline-flex`: an inline-flex
// row led by a glyph sat on the button's own line by the glyph's bottom edge (a glyph has no baseline), which made a pill
// with a glyph 5px taller than one without and lifted its label 2px above the "Next" beside it (2026-12-17).
const ROW = `flex items-baseline`;
// A quiet count is a plain number on its word's baseline: a size down from a tab's or a title's word, and in a pill, whose
// word is the smallest type there is room for, that word's own size in a lighter ink and weight.
const quietCount = computed(() =>
    variant === `pills` ? `ml-1 font-normal tabular-nums text-subtle` : [`ml-1 tabular-nums text-muted`, variant === `underline` && size === `xs` ? `text-2xs` : `text-xs`],
);
// A quiet mark likewise: the line glyph (its own frame kept, as beside any label), centred on the word, in the running
// ink while it turns.
const quietMark = (turning: boolean): string => `ml-1.5 self-center text-xs ${turning ? `text-link` : `text-muted`}`;
// Never a plate in the bar's title: beside "Changes" it read as a button, and the tile that led there wears one already.
const plated = (option: { tone?: CountBadgeTone }): boolean => option.tone !== undefined && variant !== `title`;
// The attention glyph is its own plate, as large as the plates beside it (its disc is 5/6 of the glyph's box).
const markInk = (option: { tone?: CountBadgeTone; markSpin?: boolean }): string =>
    plated(option) ? `ml-1.5 self-center text-base ${countBadgeInk(option.tone)}` : quietMark(option.markSpin === true);

// One step up the type scale from the pill of the same `size`, deliberately: a pill labels a control, where a tab
// names what the reader is looking at, and at the pill's size it read as a control that had lost its box. The
// padding is under the label only — the rule has to clear the descenders without floating away from the word.
//
// Real height on a coarse pointer, NOT `touch-target`: that overlay is centred on its element, so on a 24px tab it
// reaches 10px past the strip and takes presses meant for whatever sits under it (in the chat rail, the filter
// field 6px below). `items-end` spends the extra height upward, so the label keeps its rule and the target grows
// into the header's own margin instead.
//
// An unselected tab shows a faint rule under the pointer: the selection's own mark, previewed where a press would put it.
const underlineTab = (active: boolean): string =>
    ui.tab(
        active,
        // Never squeezed or broken: the strip scrolls instead (segmented.ts).
        `shrink-0 whitespace-nowrap`,
        coarse.value ? `flex min-h-11 items-end` : ``,
        size === `xs` ? `pb-1.5 text-xs` : `pb-2 text-sm`,
        !active && `hover:border-b-line`,
        // Once the gliding rule (below) has its place, it is the selection's mark and the tab's own goes clear.
        active && rule.value !== undefined && `border-b-transparent`,
    );

const look = computed(() => segmented({ variant, stretch: variant === `pills` && stretch, size, wrap }));

// Tabs that outgrow their line scroll, so the open one is scrolled to wherever it is chosen from: a link straight to
// the last tab, or a press on one half out of view. By hand rather than `scrollIntoView`, which also scrolls every
// scroller above the strip, the page included. The step past the tab clears the strip's fade (utilities.css
// `.ui-more-end`, 2.5rem), which otherwise lay over the open tab's own last letters, and leaves its neighbour under it, so
// the reader can see there is more on that side.
const PEEK = 48;
const reveal = (): void => {
    const strip = track.value;
    const open = strip?.querySelectorAll<HTMLElement>(`[role="tab"]`)[tabStop.value];
    if (variant !== `underline` || strip === undefined || open === undefined || strip.scrollWidth <= strip.clientWidth) {
        return;
    }
    const edge = strip.getBoundingClientRect();
    const tab = open.getBoundingClientRect();
    if (tab.left < edge.left) {
        strip.scrollLeft -= edge.left - tab.left + PEEK;
    } else if (tab.right > edge.right) {
        strip.scrollLeft += tab.right - edge.right + PEEK;
    }
};

// Which ends hold tabs the line cannot: the strip fades there (utilities.css, `.ui-more-start`), since a cut that lands
// between two words, on a phone with no scrollbar, reads as the end of the list.
const more = ref({ start: false, end: false });
const readEnds = (): void => {
    const strip = track.value;
    if (strip === undefined || variant === `pills`) {
        return;
    }
    const start = strip.scrollLeft > 1;
    const end = Math.ceil(strip.scrollLeft + strip.clientWidth) < strip.scrollWidth - 1;
    if (start !== more.value.start || end !== more.value.end) {
        more.value = { start, end };
    }
};

// THE GLIDING RULE: one bar under the strip that slides from the tab being left to the one chosen, rather than one
// rule going out as another comes in, so the eye is carried to where the selection went. The bar takes the tab's
// measured width: scaling a 1px-wide layer magnifies its raster rounding at fractional zoom or display scales, so
// the painted rule can spill into the next tab even when its layout bounds are right. Translated from the tab's
// offset in the strip, which scrolls with it. The first placement takes no time (nothing slid there); after that it
// moves on the house curve at `--motion-base`, which reads 0ms under the reduced-motion switch. Until it is measured
// (and with no layout at all, as in a test) the open tab draws its own rule, so nothing is ever unmarked.
const rule = ref<{ x: number; width: number }>();
const gliding = ref(false);
const place = (): void => {
    const open = track.value?.querySelectorAll<HTMLElement>(`[role="tab"]`)[tabStop.value];
    if (variant !== `underline` || open === undefined || open.offsetWidth === 0) {
        return;
    }
    const next = { x: open.offsetLeft, width: open.offsetWidth };
    if (rule.value?.x === next.x && rule.value.width === next.width) {
        return;
    }
    rule.value = next;
    if (!gliding.value) {
        requestAnimationFrame(() => requestAnimationFrame(() => (gliding.value = true)));
    }
};
// MEASURED BY THE FRAME, NEVER IN THE PRESS. Where the open tab stands was read in the press's own flush, right after
// everything the tab opens had mounted, so the browser laid the whole new page out there and then, only to do it again
// once that page's own reads had answered (45-150ms a press on the settings tabs, 2026-12-22). An observer's word on an
// element comes after the frame's own layout and before its paint, so the open tab is observed anew instead: the rule and
// the scroll land in the same frame, and nothing is laid out for them.
// It also changes size under a count that ticks, a label a language swaps, a font arriving: every tab is watched, so
// the rule follows the one it sits under, and the ones before it that push it along.
let sizes: ResizeObserver | undefined;
let toReveal = true;
// Where the last reveal left the strip. Tabs measured before their font arrived grow after it, and the open one, brought
// into view at the old widths, ended half under the fade: until the reader scrolls the strip, each new measure brings it
// in again.
let revealedAt: number | undefined;
const measured = (): void => {
    place();
    if (toReveal || (track.value !== undefined && track.value.scrollLeft === revealedAt)) {
        toReveal = false;
        reveal();
        revealedAt = track.value?.scrollLeft;
    }
    readEnds();
};
const observe = (): void => {
    sizes?.disconnect();
    if (variant === `pills` || track.value === undefined) {
        return;
    }
    if (!(`ResizeObserver` in globalThis)) {
        measured();
        return;
    }
    sizes = new ResizeObserver(measured);
    sizes.observe(track.value);
    track.value.querySelectorAll(`[role="tab"]`).forEach((tab) => sizes?.observe(tab));
};
onMounted(observe);
onBeforeUnmount(() => sizes?.disconnect());
watch(
    tabStop,
    () => {
        toReveal = true;
        const open = track.value?.querySelectorAll<HTMLElement>(`[role="tab"]`)[tabStop.value];
        if (sizes === undefined || open === undefined) {
            observe();
            return;
        }
        sizes.unobserve(open);
        sizes.observe(open);
    },
    { flush: `post` },
);
watch(() => options.map((option) => option.value).join(`\u0000`), observe, { flush: `post` });
const ruleStyle = computed(() =>
    rule.value === undefined ? undefined : { translate: `${rule.value.x}px 0`, width: `${rule.value.width}px` },
);
const optionClass = (active: boolean): string => (variant === `underline` ? underlineTab(active) : look.value.option({ active }));
</script>

<template>
    <div
        ref="track"
        role="tablist"
        :data-turn-live="(turns ?? variant !== `pills`) ? `` : undefined"
        :class="[look.track(), variant === `underline` ? `relative` : `isolate`, more.start && `ui-more-start`, more.end && `ui-more-end`]"
        @scroll.passive="readEnds"
    >
        <button
            v-for="(option, index) in options"
            :key="option.value"
            type="button"
            role="tab"
            :aria-selected="model === option.value"
            :tabindex="index === tabStop ? 0 : -1"
            :aria-label="nameOf(option)"
            v-tooltip.bottom="option.markTitle ?? option.title"
            :aria-disabled="option.disabled === true ? `true` : undefined"
            :class="[optionClass(model === option.value), option.disabled === true && `cursor-not-allowed opacity-50`]"
            :aria-haspopup="opens(option) ? `dialog` : undefined"
            :aria-expanded="opens(option) ? menuOpen : undefined"
            @click="press(option, $event)"
            @keydown="navigate($event, index)"
        ><span :class="ROW"
            ><Icon v-if="option.icon !== undefined" :name="option.icon" class="mr-1.5 text-sm" /><!--
            The same fill Avatar gives a person, shrunk to what a pill can carry: no face, just enough colour to tie
            this option to the marks it filters to.
         --><span
                v-else-if="option.hue !== undefined"
                :class="ui.dot(`mr-1.5 self-center`)"
                :style="{ backgroundColor: `hsl(${option.hue} 55% 52%)` }"
            /><!--
            -->{{ option.label }}<span v-if="option.detail !== undefined" class="max-w-48 truncate whitespace-pre font-normal text-subtle tabular-nums">{{ ` ${option.detail}` }}</span
            ><Icon v-if="opens(option)" name="chevron-down" class="ml-1 self-center text-3xs text-subtle" /><!--
            Where a tone says it waits for a person, the same plate the rail and the phone tab bar draw (countBadge.ts),
            minus their ring: those overlap the glyph they badge and need separating from it, where this one sits beside
            a label. A mark is the symbol alone on a square plate, heavier than the pack's line (countBadge.ts, plateMark).
         --><Icon
                v-if="option.mark !== undefined && (!plated(option) || platesItself(option.mark))"
                :name="option.mark"
                :spin="option.markSpin === true"
                :class="markInk(option)"
            /><span v-else-if="option.mark !== undefined" :class="[MARK_CHIP, countBadgePlate(option.tone)]"
                ><Icon :name="plateMark(option.mark)" :spin="option.markSpin === true" :class="PLATE_MARK_INK" /></span
            ><span v-else-if="option.badge !== undefined && option.badge > 0" :class="plated(option) ? [CHIP, countBadgePlate(option.tone)] : quietCount">{{
                countBadgeText(option.badge)
            }}</span></span>
        </button>
        <span
            v-if="ruleStyle !== undefined"
            aria-hidden="true"
            class="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-primary-500 will-change-[translate]"
            :class="gliding && `transition-[translate,width] duration-(--motion-base) ease-smooth`"
            :style="ruleStyle"
        />
    </div>
</template>
