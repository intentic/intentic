<!-- One row inside a <RowGroup> or <NavRail>: `#lead`, title + description, a `#meta` cluster of facts, and a `#control` cluster of actions.
     The title says what the row is by itself, and a description is a fact about it (a status, an address). What a setting
     means, where its name cannot say it, is `#hint`: a drawn card that opens on the name (2026-12-26). -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUpdated, ref, useSlots, watch } from "vue";
import { FACE_SIZES } from "../brand/roleFace.js";
import type { IconName } from "../../icons/iconSets.js";
import InfoHint from "../feedback/InfoHint.vue";
import Icon from "../primitives/Icon.vue";
import { useDevice } from "../../composables/useDevice.js";
import { vTooltip } from "../../lib/tooltip.js";
import {
    lastIndents,
    provideOnRow,
    ROW_DESCRIPTION_TOUCH,
    ROW_TIERS as TIERS,
    ROW_TITLE_TOUCH,
    ROW_TONES as TONES,
    ROW_TOGGLE_SIZES,
    ROW_WASH_BLEED_FULL,
    type RowDensity,
    type RowTone,
    useRowDensity,
    useRowFlushInline,
    useRowLines,
} from "./row.js";

const {
    as = `div`,
    interactive = false,
    chevron = false,
    tone = `default`,
    density,
    lead = `icon`,
    selected = false,
    flush = false,
    wideControl = false,
    oneLine = false,
    controls,
    headerButton = false,
    headlineGuard = false,
    href,
    description,
    icon,
    indent = false,
    headerExpanded,
    title,
} = defineProps<{
    icon?: IconName;
    title?: string;
    description?: string;
    href?: string;
    /** `button` for a row that is PICKED (rails, selectable lists): it's what puts the row on the tab order. */
    as?: `div` | `label` | `button`;
    interactive?: boolean;
    // The row's "this opens" mark. Always the LAST thing on the row, after `#control`: it belongs to the whole row,
    // not to any one action, so it sits in one column at the trailing edge whether a row has no verbs or five. A row
    // that draws its own (a rotating disclosure toggle) passes it as `#chevron`, which takes the same place.
    chevron?: boolean;
    tone?: RowTone;
    // Leave unset inside a <RowGroup> (it publishes the tier); outside one this falls back to `comfortable`,
    // the masthead's tier.
    density?: RowDensity;
    // What `#lead` draws: `face` hands the slot a face-sized mark and spends the tier's `facePad`, since a drawn
    // face needs more box than a glyph to stay readable. The row's height is unchanged either way.
    lead?: `icon` | `face`;
    /** Paints the app-wide selected tint; implies `interactive`, since a row you can pick is a row you can hover. */
    selected?: boolean;
    // Renders the title as a real heading, one step up in size (`text-lg`, since this app's `text-base` IS body size).
    heading?: 2 | 3;
    /** Spins the lead icon, for a row that IS a wait; kept as a prop so it still gets the tier's size and tone. */
    spin?: boolean;
    /** Drops the tier's padding, for a row whose container already provides it. */
    flush?: boolean;
    // Sizes the trailing cluster from its own content (`grow basis-auto`, not `basis-0`, which would cap it at
    // half the free space and wrap a wide control that still fits), so a wrapping control (many swatches) stays
    // on one line while there is room and takes a line of its own — never squeezing the title — when there isn't.
    wideControl?: boolean;
    // Keeps the trailing cluster beside the headline however narrow that leaves it, for a phone row whose cluster is known
    // to be small (one press and a ⋯) and whose headline ellipsises: the tier's floor would wrap it over a few pixels.
    oneLine?: boolean;
    // Where a phone draws `#control`. Unset, the trailing cluster drops as one onto a line of its own at the right edge.
    // `under`: `#meta` and `#control` on a line that starts where the title does, the chevron staying beside the title.
    // `last`: `#control` after `#below`, its buttons sharing the row's width, for a row read before it is answered.
    controls?: `under` | `last`;
    // Makes the left region (lead, title, description) one `<button>`, with `#meta`/`#control` outside it as
    // separate controls; for <DisclosureRow>, so trailing verbs don't nest inside the toggle.
    headerButton?: boolean;
    /** `aria-expanded` for the header button; leave unset on a header button that isn't a disclosure. */
    headerExpanded?: boolean;
    /** `aria-controls` for the header button: the id of the block it opens. */
    headerControls?: string;
    // The headline's own controls (a link, a button) swallow their clicks; the rest of the headline stays
    // part of the row's press target. Judged by what the click landed on, so a title that stops being a
    // link can't leave this stale.
    headlineGuard?: boolean;
    // Starts `#below` under the row's title rather than at its edge, so a sub-block reads as belonging to this row
    // by where it begins, with no rule drawn beside it. Measured directly off the single rendered lead rather than
    // mounting `#lead` a second time.
    indent?: boolean;
}>();

const emit = defineEmits<{ headerClick: [event: MouseEvent] }>();

provideOnRow();

// The tier in force: this row's own `density` if given, else the enclosing <RowGroup>'s.
const tier = useRowDensity(() => density);
// Which of the tier's two heights it stands at: described, or in a group where some row is (row.ts `useRowLines`).
const slots = useSlots();
const described = useRowLines(() => (description !== undefined && description !== ``) || slots[`description`] !== undefined);
// On a group with no surface of its own (a dialog's), the row keeps its height and gives up its side inset.
const flushInline = useRowFlushInline();

// The two things a face changes: the mark's size, and a padding kept thin so the face fits the row's height. A block under
// the headline fills that height, and the thin padding set it against the card's edge, so there the tier's own holds. Read
// as the row is drawn, since a slot that comes and goes is nothing a computed hears of.
const mark = computed(() => (lead === `face` ? FACE_SIZES.row : TIERS[tier.value].mark));
const pad = (): string => (lead === `face` && slots[`below`] === undefined ? TIERS[tier.value].facePad : TIERS[tier.value].pad);

// See `controls`: from `md` up every row keeps the one trailing cluster.
const { mobile } = useDevice();
const place = computed(() => (mobile.value ? controls : undefined));

// Measures the exact inline-start offset of the title column from the row's header box so `#below`, and a phone's
// line of controls, align under the title without double-mounting `#lead` (which would duplicate SVGs, avatars, and CDN brand fetches).
const headerEl = ref<HTMLElement>();
const headlineEl = ref<HTMLElement>();
const aligns = (): boolean =>
    (indent && slots[`below`] !== undefined) || (place.value === `under` && (slots[`meta`] !== undefined || slots[`control`] !== undefined));
// Drawn first at what the last row of its shape measured, since a list's rows line up: from 0, every row of a list is
// drawn twice and the page laid out again between the two.
const alike = computed(() => [tier.value, lead, icon !== undefined, slots[`lead`] !== undefined, mobile.value].join(`,`));
const indentPx = ref(aligns() ? (lastIndents.get(alike.value) ?? 0) : 0);
const measureIndent = (): void => {
    const header = headerEl.value;
    const headline = headlineEl.value;
    if (!aligns() || header === undefined || headline === undefined) {
        indentPx.value = 0;
        return;
    }
    const hRect = header.getBoundingClientRect();
    // Not laid out: the observer says when it is.
    if (hRect.width === 0) {
        return;
    }
    const tRect = headline.getBoundingClientRect();
    const rtl = getComputedStyle(header).direction === `rtl`;
    indentPx.value = Math.max(0, Math.round(rtl ? hRect.right - tRect.right : tRect.left - hRect.left));
    lastIndents.set(alike.value, indentPx.value);
};
let indentObserver: ResizeObserver | undefined;
const observeIndent = (): void => {
    if (headerEl.value !== undefined && headlineEl.value !== undefined && typeof ResizeObserver !== `undefined`) {
        indentObserver = new ResizeObserver(measureIndent);
        indentObserver.observe(headerEl.value);
        indentObserver.observe(headlineEl.value);
    }
};
const syncIndentObserver = (): void => {
    indentObserver?.disconnect();
    indentObserver = undefined;
    if (!aligns()) {
        indentPx.value = 0;
        return;
    }
    measureIndent();
    observeIndent();
};
// Once there is something to measure, or what stands under the title keeps to the row's edge until the row is next drawn,
// and jumps in from it then. Drawn at an indent already known, it is checked by the observer, whose first word comes with
// the layout and ahead of the paint.
onMounted(() => (aligns() && lastIndents.has(alike.value) ? observeIndent() : syncIndentObserver()));
watch(
    () => [indent, place.value, tier.value, lead, icon] as const,
    syncIndentObserver,
    { flush: `post` },
);
onUpdated(() => {
    if (aligns()) {
        if (indentObserver === undefined) {
            syncIndentObserver();
        } else {
            measureIndent();
        }
    } else if (indentObserver !== undefined) {
        syncIndentObserver();
    }
});
onBeforeUnmount(() => indentObserver?.disconnect());

// The header button eats its own click, or its press and the row's outer press (<DisclosureRow>) would
// both fire and the row would toggle straight back.
const onHeaderClick = (event: MouseEvent): void => {
    if (!headerButton) {
        return;
    }
    event.stopPropagation();
    emit(`headerClick`, event);
};

// A pointer crosses the names on its way down a list: a hint's card is for one that rests there.
const HINT_REST_MS = 250;

// What counts as a control for `headlineGuard`: the native interactives plus their ARIA-role equivalents.
const HEADLINE_CONTROLS = `a[href], button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [contenteditable="true"]`;

// See `headlineGuard`. Scoped with `contains`, not `closest` alone, so it can't match a control outside
// the headline (e.g. a `hit="header"` button that owns the whole row).
const onHeadlineClick = (event: MouseEvent): void => {
    if (!headlineGuard) {
        return;
    }
    const { target, currentTarget } = event;
    const view = (currentTarget as Node | null)?.ownerDocument?.defaultView ?? window;
    if (!(target instanceof view.Element) || !(currentTarget instanceof view.Element)) {
        return;
    }
    const control = target.closest(HEADLINE_CONTROLS);
    if (control !== null && currentTarget.contains(control)) {
        event.stopPropagation();
    }
};

// A row you pick from stays muted until reached for; keyed on `as="button"`, the signal that this row
// is one of a set.
const picked = as === `button`;

// Whether the row is where its description is read, rather than the way to a page or a drawer that says it: under a finger
// such a row holds none of it back. An open drawer's row is read with what it opened.
const says = computed(() => tier.value !== `dense` && !chevron && href === undefined && (!headerButton || headerExpanded));

// A title longer than the headline's floor claims the floor and no more: claiming its whole length put a lone switch on a
// line under it, where the two stand side by side once the title wraps. In letters, since nothing is measured here: the
// floors (row.ts `headline`) hold about this many.
const LONG_TITLE = 26;
const longTitle = computed(() => title !== undefined && title.length > LONG_TITLE);

// Whether this row draws the hover/selected wash itself; a flush one then bleeds past its text (ROW_WASH_BLEED_FULL).
const washes = computed(() => interactive || selected || href !== undefined || as !== `div`);
</script>

<template>
    <component
        :is="href !== undefined ? `a` : as"
        :href="href"
        :target="href !== undefined ? `_blank` : undefined"
        :rel="href !== undefined ? `noopener` : undefined"
        :type="as === `button` && href === undefined ? `button` : undefined"
        :aria-current="selected ? `true` : undefined"
        data-row
        class="group flex w-full flex-wrap content-center items-center justify-between gap-x-4 gap-y-2 text-left"
        :class="[
            // The tier's height for a bare or a described row (row.ts), which a flush row leaves to the container padding it.
            flush ? `` : [pad(), described ? TIERS[tier].heightDescribed : TIERS[tier].heightBare],
            flushInline ? (washes ? ROW_WASH_BLEED_FULL : `!px-0`) : ``,
            // The app's one hover wash and one pick: the plate, its icon in the accent (styles/utilities.css). This used to
            // carry its own `hover:bg-content/5`: the same 5% by luck rather than by reference.
            washes ? `ui-row-select` : ``,
            selected ? `ui-row-select-on` : ``,
        ]"
    >
        <!-- The row is its own headline line. Wraps rather than squeezes: below the tier's headline width the trailing cluster takes a line of its own, since a title crushed to one word per line is not a narrower row, it's a broken one. -->
        <!-- The left region takes the free space (`grow`) rather than shrink-wrapping the title, so the gap after a short name is still part of the hit area. -->
        <component
            :is="headerButton ? `button` : `div`"
            ref="headerEl"
            :type="headerButton ? `button` : undefined"
            :aria-expanded="headerButton ? headerExpanded : undefined"
            :aria-controls="headerButton ? headerControls : undefined"
            class="flex min-w-0 grow items-center"
            :class="[
                TIERS[tier].gap,
                // A title alone claims only the room it needs on a phone, so a one-word title keeps its control beside it
                // instead of reserving the tier's floor and pushing the control onto a line of its own. From `md` up every
                // headline reserves the floor, so a long title takes an ellipsis rather than a second line for the cluster.
                // A chevron alone is no cluster to make room for: a long title went on one line and the chevron on another.
                oneLine
                    ? `basis-0`
                    : description === undefined && !$slots[`description`] && place === undefined && ($slots[`meta`] || $slots[`control`])
                      ? [longTitle ? TIERS[tier].headline : `basis-auto`, TIERS[tier].headlineWide]
                      : TIERS[tier].headline,
                headerButton
                    ? `cursor-pointer rounded-sm text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary-500`
                    : ``,
            ]"
            @click="onHeaderClick"
        >
            <!-- The lead mark's size, handed to the slot so callers don't look up or restate the tier's number. -->
            <slot name="lead" :mark="mark" :icon-class="TIERS[tier].icon" />
            <Icon
                v-if="icon !== undefined"
                :name="icon"
                :spin="spin"
                data-row-icon
                class="shrink-0"
                :class="[TIERS[tier].icon, selected && tone === `default` ? `text-link` : TONES[tone]]"
            />
            <!-- `break-words` so an address, a path or an id breaks instead of running out of its box and painting over the `#meta` cluster beside it. -->
            <div ref="headlineEl" class="min-w-0 flex-1 break-words" @click="onHeadlineClick">
                <!-- One line, whatever the title says: a name that runs long takes an ellipsis (and the whole of it on hover), never a
                     second line that makes this row taller than the ones beside it. Under a finger there is no hover, so it takes
                     the lines it needs (ROW_TITLE_TOUCH). A `#title` slot keeps to one line itself (`min-w-0 truncate` on its
                     text): clipping it here would also clip the hover wash, focus ring and touch target of a link or a rename
                     field inside it. -->
                <component
                    :is="heading === undefined ? `div` : `h${heading}`"
                    v-if="title !== undefined || $slots[`title`]"
                    v-tooltip.overflow="$slots[`title`] || $slots[`hint`] ? undefined : title"
                    data-row-title
                    class="min-w-0"
                    :class="[
                        $slots[`title`] || $slots[`hint`] ? `` : [`truncate`, tier === `dense` ? `` : ROW_TITLE_TOUCH],
                        TIERS[tier].title,
                        heading === undefined ? `` : `text-lg`,
                        picked && !selected ? `text-muted group-hover:text-content` : `text-content`,
                    ]"
                >
                    <!-- `#hint` is a trigger of its own inside the row, so it is for a row that is read or switched, never one that is
                         itself a button (`as="button"`, `headerButton`). The dotted line says the name answers: while a pointer is on
                         the row, and always under a finger, which has no hover to find it by. -->
                    <InfoHint v-if="$slots[`hint`]" :label="title ?? ``" :delay="HINT_REST_MS" wide class="max-w-full *:min-w-0">
                        <template #trigger>
                            <span
                                class="min-w-0 truncate text-content decoration-subtle decoration-dotted underline-offset-4 group-hover:underline pointer-coarse:underline"
                                :class="ROW_TITLE_TOUCH"
                                ><slot name="title">{{ title }}</slot></span
                            >
                        </template>
                        <slot name="hint" />
                    </InfoHint>
                    <slot v-else name="title">{{ title }}</slot>
                </component>
                <!-- One line from `md` up and two on a phone, where the text column is a third as wide: the rest is on hover, and
                     under a finger on the page the row opens; a row that opens nothing says all of it there (`says`). A
                     `#description` slot keeps to one line itself, for the title's reason, and puts what needs a line of its own
                     (a state's way out, a failure) in `#below`. -->
                <p
                    v-if="description !== undefined || $slots[`description`]"
                    v-tooltip.overflow="$slots[`description`] ? undefined : description"
                    class="min-w-0 text-muted"
                    :class="[$slots[`description`] ? `` : [`line-clamp-2 md:line-clamp-1`, says ? ROW_DESCRIPTION_TOUCH : ``], TIERS[tier].description]"
                >
                    <slot name="description">{{ description }}</slot>
                </p>
            </div>
        </component>
        <!-- `ml-auto` only bites on the line this wraps onto, where it keeps the cluster on the row's right edge rather than under the icon. -->
        <!-- Never wider than the row: a cluster that outgrows even a line of its own (a member's role, areas and remove on a phone) breaks between its own items instead of running off the card's edge. Facts alone break within themselves, so the chevron is never left on a line of its own. -->
        <div
            v-if="($slots[`meta`] && place !== `under`) || ($slots[`control`] && place === undefined) || $slots[`chevron`] || chevron || href !== undefined"
            class="flex max-w-full items-center justify-end gap-2"
            :class="[wideControl ? `grow basis-auto` : `ml-auto shrink-0`, $slots[`control`] && place === undefined ? `flex-wrap` : ``]"
        >
            <!-- Facts, not controls: tabular so a column of sizes/times lines up, muted so the row's name still leads. -->
            <div v-if="$slots[`meta`] && place !== `under`" class="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 text-2xs tabular-nums text-subtle">
                <slot name="meta" />
            </div>
            <!-- `display: contents` keeps the cluster's layout invisible while still catching clicks (`.stop`), so a control here never also toggles the row. -->
            <div v-if="$slots[`control`] && place === undefined" class="contents" @click.stop><slot name="control" /></div>
            <!-- Last, after every verb: the trailing edge is where every row in the app keeps its chevron, so they line up down a list. -->
            <slot name="chevron">
                <Icon
                    v-if="chevron || href !== undefined"
                    name="chevron-right"
                    class="shrink-0 text-subtle transition group-hover:text-muted"
                    :class="ROW_TOGGLE_SIZES[tier]"
                    aria-hidden="true"
                />
            </slot>
        </div>
        <!-- `controls="under"`, on a phone: a line that starts where the title does, by the same measure as `indent`. -->
        <div
            v-if="place === `under` && ($slots[`meta`] || $slots[`control`])"
            class="ui-row-presses flex min-w-0 basis-full flex-wrap items-center gap-2"
            :style="indentPx > 0 ? { paddingInlineStart: `${indentPx}px` } : undefined"
        >
            <div v-if="$slots[`meta`]" class="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-2xs tabular-nums text-subtle"><slot name="meta" /></div>
            <div v-if="$slots[`control`]" class="contents" @click.stop><slot name="control" /></div>
        </div>
        <!-- A line of its own under the headline: the wrap spaces it by `gap-y-2`, and its margin makes up the rest of the 0.75rem.
             When indented, `padding-inline-start` matches the measured lead+gap width with zero duplicate lead DOM. -->
        <div
            v-if="$slots[`below`]"
            class="mt-1 min-w-0 basis-full"
            :style="indent && indentPx > 0 ? { paddingInlineStart: `${indentPx}px` } : undefined"
        >
            <slot name="below" />
        </div>
        <!-- `controls="last"`, on a phone: equal shares of the line, breaking onto another before a label is cut. -->
        <div v-if="place === `last` && $slots[`control`]" class="mt-1 flex basis-full flex-wrap gap-2 *:flex-1" @click.stop><slot name="control" /></div>
    </component>
</template>
