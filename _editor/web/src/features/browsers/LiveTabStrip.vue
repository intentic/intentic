<!-- The browser's tab strip, drawn the way every desktop browser draws one: the selected tab lifts out of the strip and
     runs into the toolbar under it, the others sit on the strip with a hairline between them, each shrinks as more
     open, and the + rides right after the last, always there. The lifted shape is one piece that slides from tab to tab
     rather than a background that jumps, and a tab grows in as it opens and folds away as it closes. Middle-click closes
     a tab and double-clicking the empty strip opens one, the two gestures a browser's own strip answers to. Pinned tabs
     (a live app, the desktop, a window on it) lead, set off from the web pages by a hairline. When the web pages come
     from more than one window, each window's run of tabs opens with a small mark of whose it is. A web page shows
     its site's icon at rest and a speaker while it plays sound (pressed, it mutes); a right-click opens the tab's own
     menu, whose rows the caller gives; and a tab is dragged along its own window's run to a new place, or, where the
     caller has somewhere to put it (`carrier`), off the strip into a window of its own. A TAB IN A WINDOW OF ITS OWN KEEPS
     ITS PLACE, drawn apart from the page the strip runs into: a ring closed on every side, where a tab here is open at the
     foot, which lights while that window has the keyboard. Pressed, it brings the window forward; the mark at its end puts
     it back. What a tab IS stays the caller's: this draws, it decides nothing. -->
<script setup lang="ts">
import { ContextMenu, Icon, SandboxLogo, type TooltipValue, ui, useDevice, vMiddleclick } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useT } from "@intentic/ui/i18n";
import { wheelSideways } from "../../lib/wheelSideways";
import { type StripCarrier, stepsAside, useStripCarry } from "./strip/stripCarry";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import StripLift from "./strip/StripLift.vue";
import { runOf, stripItems, type StripGroup, type StripTab } from "./stripTab";

const {
    tabs,
    activeId,
    menuOf,
    carrier,
    docking,
    launcher = true,
    newTabNote,
} = defineProps<{
    tabs: readonly StripTab[];
    activeId: string | undefined;
    // A tab's own menu, read when it is right-clicked; none for a tab that has nothing to offer.
    menuOf?: ((tab: StripTab) => MenuItem[]) | undefined;
    // What takes a tab dragged off the strip; without one, a tab goes no further than its run.
    carrier?: StripCarrier | undefined;
    // A tab on its way back from its window, by its id and where over the strip its pointer is: drawn as a tab again there.
    docking?: { readonly id: string; readonly x: number } | undefined;
    // The launcher's chevron beside the +; none where a web tab is all there is to open (the person's own browser).
    launcher?: boolean;
    // What a new tab has for the reader that nothing on the strip shows: the + wears its count.
    newTabNote?: { readonly count: number; readonly note: string } | undefined;
}>();

// `quickOpen` is a web tab straight away, what a browser's + and a double-click on its strip both do; `open` is the
// launcher's chevron beside the +, handed its own button so a menu can hang off it. `pickGroup` is a window's label,
// which puts that window in front.
const emit = defineEmits<{
    pick: [tab: StripTab];
    close: [tab: StripTab];
    pickGroup: [group: StripGroup];
    open: [anchor: HTMLElement];
    quickOpen: [];
    // Its speaker pressed: silence it, or let it be heard again.
    mute: [tab: StripTab];
    // Dragged along its run (runOf) and let go at `to`, a place among that run's tabs.
    move: [tab: StripTab, to: number];
    // A tab in a window of its own is wanted back here.
    putBack: [tab: StripTab];
}>();

const t = useT();
// A finger needs the new-tab pair apart (the template, by the + press).
const { coarse } = useDevice();

const stripEl = ref<HTMLElement | undefined>();

// The lifted shape under the selected tab: where it sits, read off the tab itself, and whether moving it animates. Not
// on its first placement, which would otherwise slide in from the strip's left edge as the view opens.
const indicator = ref<{ left: number; width: number } | undefined>();
const gliding = ref(false);

// A tab on its way out still carries the mark it had; the shape goes to the one staying.
const SELECTED = `.browser-tab[data-selected="true"]:not(.tab-leave-active)`;

const measure = (): void => {
    const tab = stripEl.value?.querySelector<HTMLElement>(SELECTED);
    indicator.value = tab === null || tab === undefined ? undefined : { left: tab.offsetLeft, width: tab.offsetWidth };
};

// Tabs growing in or folding away move every tab beside them for as long as the fold lasts, so the shape is re-read
// every frame of it rather than once at the start.
const FOLLOW_MS = 320;
let frame = 0;
let followUntil = 0;
const tick = (): void => {
    measure();
    frame = performance.now() < followUntil ? requestAnimationFrame(tick) : 0;
};
const follow = (): void => {
    followUntil = performance.now() + FOLLOW_MS;
    if (frame === 0) {
        tick();
    }
};

// Keeps the selected tab in view, so a crowded strip can't leave the page on screen off it: as tabs come and go, and as
// the strip narrows under them.
const reveal = (): void => stripEl.value?.querySelector(SELECTED)?.scrollIntoView({ block: `nearest`, inline: `nearest` });

watch(
    () => [activeId, tabs.map((tab) => tab.id).join(` `)],
    async () => {
        await nextTick();
        follow();
        reveal();
    },
);

let resize: ResizeObserver | undefined;
onMounted(() => {
    measure();
    resize = new ResizeObserver(() => {
        measure();
        reveal();
    });
    if (stripEl.value !== undefined) {
        resize.observe(stripEl.value);
    }
    // The first placement has painted; from here on the shape glides.
    requestAnimationFrame(() => (gliding.value = true));
});
onBeforeUnmount(() => {
    resize?.disconnect();
    cancelAnimationFrame(frame);
});

const close = (tab: StripTab): void => {
    if (tab.closable) {
        emit(`close`, tab);
    }
};

const items = computed(() => stripItems(tabs));

// ===== The tab's own menu =====

const menu = ref<{ show: (event: Event) => void } | undefined>();
const menuItems = ref<MenuItem[]>([]);
const openMenu = (event: MouseEvent, tab: StripTab): void => {
    const rows = menuOf?.(tab) ?? [];
    if (rows.length === 0) {
        return;
    }
    menuItems.value = rows;
    menu.value?.show(event);
};

// ===== Dragging a tab along its run, or off the strip =====

const tabEl = (id: string): HTMLElement | null | undefined => stripEl.value?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`);
const tabOf = (id: string): StripTab | undefined => tabs.find((tab) => tab.id === id);
const carry = useStripCarry({
    strip: () => stripEl.value,
    bar: () => stripEl.value?.closest<HTMLElement>(`[data-window-bar]`),
    elementOf: tabEl,
    runOf: (id) => runOf(tabs, id).map((tab) => tab.id),
    leaves: (id) => tabOf(id)?.out === undefined,
    carrier: () => carrier,
    moved: (id, to) => {
        const tab = tabOf(id);
        if (tab !== undefined) {
            emit(`move`, tab, to);
        }
    },
});
const onPress = (event: PointerEvent, tab: StripTab): void => {
    if (tab.movable === true) {
        carry.press(event, tab.id);
    }
};
// Out from the moment it leaves the strip, not once the app has said so; and here again over it.
const outOf = (tab: StripTab): StripTab[`out`] =>
    carry.lifted.value === tab.id ? `apart` : carry.carrying(tab.id) || docking?.id === tab.id ? undefined : tab.out;
const comesBack = (tab: StripTab): boolean => outOf(tab) !== undefined && tab.compact !== true && tab.native !== true;
const dockShift = (id: string): number => {
    const own = docking?.id === id ? tabEl(id) : undefined;
    const strip = stripEl.value;
    if (own === null || own === undefined || docking === undefined || strip === undefined) {
        return 0;
    }
    return docking.x - (strip.getBoundingClientRect().left - strip.scrollLeft + own.offsetLeft) - own.offsetWidth / 2;
};
const riding = (id: string): boolean => carry.carrying(id) || docking?.id === id;
const busy = computed(() => carry.busy() || docking !== undefined);
// One carried goes past the last tab over the rest of the bar, uncut, unless there are more tabs than are in sight: those
// stay in their own stretch.
const roams = ref(false);
watch(busy, (on) => {
    const strip = stripEl.value;
    roams.value = on && strip !== undefined && strip.scrollWidth <= strip.clientWidth;
});
// What a tab says of itself under the pointer; nothing while one is carried over it.
const hoverOf = (tab: StripTab): TooltipValue => {
    if (busy.value) {
        return undefined;
    }
    if (outOf(tab) !== undefined) {
        return { title: tab.label, note: tab.native === true ? tab.note : t(`browsers.tabWindow.ownWindow`) };
    }
    if (tab.compact === true) {
        return tab.label;
    }
    return tab.note === undefined || tab.note === `` ? undefined : { title: tab.label, note: tab.note };
};

// The place among its run a tab dropped at `x` would take: where the caller puts one that comes back.
const placeAt = (id: string, x: number): number => {
    const strip = stripEl.value;
    const others = runOf(tabs, id).filter((tab) => tab.id !== id);
    if (strip === undefined) {
        return others.length;
    }
    const from = strip.getBoundingClientRect().left - strip.scrollLeft;
    return others.filter((tab) => {
        const el = tabEl(tab.id);
        return el !== null && el !== undefined && from + el.offsetLeft + el.offsetWidth / 2 < x;
    }).length;
};
defineExpose({ placeAt });

// How far the others stand aside for one on its way back, as they do for one carried along the strip.
const aside = computed((): ReadonlyMap<string, number> => {
    const back = docking;
    const width = back === undefined ? undefined : tabEl(back.id)?.offsetWidth;
    if (back === undefined || width === undefined) {
        return new Map();
    }
    const run = runOf(tabs, back.id).map((tab) => tab.id);
    const from = run.indexOf(back.id);
    const to = placeAt(back.id, back.x);
    return new Map(run.map((id, index) => [id, stepsAside(index, from, to, width)]));
});
const shiftOf = (id: string): number => carry.shiftOf(id) + (docking?.id === id ? dockShift(id) : (aside.value.get(id) ?? 0));
</script>

<template>
    <!-- The tabs scroll on their own once even their narrowest no longer fit, so the + after them never scrolls away. -->
    <div class="@container/strip flex min-w-0 flex-1 items-end">
        <!-- allow(substitutes): a browser's page tabs, each closable, dragged and lifted onto the page: documents, not the parts of one view -->
        <div
            ref="stripEl"
            role="tablist"
            class="scrollbar-none relative flex min-w-0 items-end px-2"
            :class="roams ? `` : `overflow-x-auto overflow-y-hidden`"
            @wheel="wheelSideways($event, stripEl)"
        >
            <StripLift
                v-if="indicator"
                :left="indicator.left + (activeId === undefined ? 0 : shiftOf(activeId))"
                :width="indicator.width"
                :glide="gliding && !carry.carrying(activeId ?? ``)"
            />
            <TransitionGroup name="tab">
                <template v-for="item in items" :key="item.key">
                    <!-- A window's mark: whose tabs follow, and the one press that puts that window in front. A glyph or
                         a letter, never the name: a name stood longer than the tabs it introduced and pushed them along
                         the strip. The name, who has the window and its tabs are the hover's; a dot only when the
                         window wants a look (asking for help, an agent at work in it). -->
                    <button
                        v-if="item.kind === `label`"
                        type="button"
                        :data-seam="item.seam"
                        class="browser-group group/mark relative flex h-8 shrink-0 cursor-pointer items-center px-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
                        :aria-label="item.group.note === undefined ? item.group.label : `${item.group.label}, ${item.group.note}`"
                        v-tooltip.bottom="{ title: item.group.label, note: item.group.note }"
                        @click="emit('pickGroup', item.group)"
                    >
                        <!-- The window in front is the kit's pick: its glyph inked (a letter takes the accent), no plate. -->
                        <span
                            class="relative flex size-5 items-center justify-center rounded-md text-2xs font-semibold leading-none transition-colors"
                            :class="
                                item.group.current
                                    ? 'ui-row-select-on text-link'
                                    : 'text-subtle group-hover/mark:bg-content/5 group-hover/mark:text-content'
                            "
                        >
                            <Icon v-if="item.group.mark.kind === `icon`" :name="item.group.mark.icon" data-select-glyph class="text-xs" />
                            <template v-else>{{ item.group.mark.letter }}</template>
                            <span
                                v-if="item.group.dot"
                                class="absolute -right-0.5 -top-0.5 size-1.5 rounded-full ring-2 ring-canvas"
                                :class="item.group.dot"
                            />
                        </span>
                    </button>
                    <!-- The tab and its close are siblings, not nested: a button cannot hold one. -->
                    <div
                        v-else
                        :data-selected="item.tab.id === activeId"
                        :data-seam="item.seam"
                        :data-tab-id="item.tab.id"
                        :data-out="outOf(item.tab)"
                        class="browser-tab group/tab @container relative flex h-8 items-center transition-colors"
                        :class="[
                            item.tab.compact === true ? 'w-11 shrink-0' : outOf(item.tab) === undefined ? 'w-60 min-w-14 shrink' : 'w-48 min-w-14 shrink',
                            item.tab.id === activeId || outOf(item.tab) === `front` ? 'text-content' : 'text-muted hover:text-content',
                            riding(item.tab.id) ? 'tab-carried' : busy ? 'tab-stepping' : '',
                        ]"
                        :style="shiftOf(item.tab.id) === 0 ? undefined : { translate: `${shiftOf(item.tab.id)}px` }"
                        v-middleclick="() => close(item.tab)"
                        @pointerdown="onPress($event, item.tab)"
                        @contextmenu.prevent="openMenu($event, item.tab)"
                    >
                        <button
                            type="button"
                            role="tab"
                            :aria-selected="item.tab.id === activeId"
                            class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch rounded-t-lg pl-3 pr-1 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500 @max-[4.5rem]:justify-center @max-[4.5rem]:px-0"
                            :aria-label="item.tab.compact === true ? item.tab.label : undefined"
                            v-tooltip.bottom="hoverOf(item.tab)"
                            @click="emit('pick', item.tab)"
                        >
                            <!-- Squeezed, a tab gives up what a browser's does: the selected one its glyph and then its title, keeping
                                 its close; the rest their title, keeping the glyph that still says what each is. -->
                            <!-- The site's own icon, inline from the sandbox: drawing it asks nothing of the site. -->
                            <span
                                v-if="item.tab.favicon !== undefined"
                                class="relative size-4 shrink-0"
                                :class="item.tab.id === activeId && item.tab.closable ? '@max-[5.5rem]:hidden' : ''"
                            >
                                <img
                                    :src="item.tab.favicon"
                                    alt=""
                                    draggable="false"
                                    class="size-4 object-contain"
                                    :class="item.tab.spin === true ? 'tab-icon-waits' : ''"
                                />
                                <Icon
                                    v-if="item.tab.spin === true"
                                    name="spinner"
                                    spin
                                    class="tab-spinner absolute inset-0 m-auto text-2xs"
                                    aria-hidden="true"
                                />
                            </span>
                            <span
                                v-else-if="item.tab.place !== undefined && item.tab.spin !== true"
                                class="flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-sm text-3xs"
                                :class="item.tab.id === activeId && item.tab.closable ? '@max-[5.5rem]:hidden' : ''"
                            >
                                <SandboxLogo :image="item.tab.place.image" :name="item.tab.place.name" />
                            </span>
                            <Icon
                                v-else
                                :name="item.tab.icon"
                                :spin="item.tab.spin === true"
                                class="shrink-0 text-2xs"
                                :class="[item.tab.tint, item.tab.id === activeId && item.tab.closable ? '@max-[5.5rem]:hidden' : '']"
                            />
                            <span class="min-w-0 flex-1 truncate @max-[4.5rem]:hidden">{{ item.tab.label }}</span>
                            <span v-if="item.tab.kind" class="sr-only">, {{ item.tab.kind }}</span>
                            <span v-if="outOf(item.tab) !== undefined" class="sr-only">, {{ t(`browsers.tabWindow.ownWindow`) }}</span>
                        </button>
                        <!-- The window's picture is being recorded, and this tab is what it shows. -->
                        <span
                            v-if="item.tab.recording === true"
                            class="size-1.5 shrink-0 animate-pulse rounded-full bg-danger @max-[6.5rem]:hidden"
                            role="img"
                            :aria-label="t(`browsers.tools.recording`)"
                            v-tooltip.bottom="t(`browsers.tools.recording`)"
                        />
                        <Icon
                            v-if="item.tab.agent === true"
                            name="robot"
                            class="shrink-0 text-3xs text-muted @max-[6.5rem]:hidden"
                            role="img"
                            :aria-label="t(`browsers.browsers.agentTab`)"
                        />
                        <span
                            v-if="item.tab.waiting !== undefined"
                            class="tab-waits shrink-0"
                            role="img"
                            :aria-label="item.tab.waiting.note"
                            v-tooltip.bottom="item.tab.waiting.note"
                        >
                            <ViewBadgeChip :badge="{ count: item.tab.waiting.count }" />
                        </span>
                        <!-- Playing or muted: the speaker says which, and pressing it turns the sound off or back on. -->
                        <button
                            v-if="item.tab.sound !== undefined"
                            type="button"
                            :class="ui.iconButton({ size: `xs`, round: true, ...(item.tab.sound === `muted` ? { tone: `muted` } : {}) }, `@max-[6.5rem]:hidden`)"
                            :aria-label="item.tab.sound === `muted` ? t(`browsers.browsers.unmuteTab`) : t(`browsers.browsers.muteTab`)"
                            :aria-pressed="item.tab.sound === `muted`"
                            v-tooltip.bottom="item.tab.sound === `muted` ? t(`browsers.browsers.unmuteTab`) : t(`browsers.browsers.playingAudio`)"
                            @click="emit('mute', item.tab)"
                        >
                            <Icon :name="item.tab.sound === `muted` ? `volume-off` : `volume-up`" class="text-3xs" />
                        </button>
                        <!-- In a window of its own: the mark says so, and pressing it puts the tab back. -->
                        <button
                            v-if="comesBack(item.tab)"
                            type="button"
                            :class="ui.iconButton({ size: `xs`, round: true }, item.tab.closable ? `@max-[10rem]:mr-1.5` : `mr-1.5`)"
                            :aria-label="t(`browsers.tabWindow.putBack`)"
                            v-tooltip.bottom="t(`browsers.tabWindow.putBack`)"
                            @click="emit('putBack', item.tab)"
                        >
                            <Icon name="picture-in-picture" class="text-3xs" />
                        </button>
                        <button
                            v-if="item.tab.closable"
                            type="button"
                            :class="
                                ui.iconButton(
                                    { size: `xs`, round: true },
                                    `mr-1.5 focus-visible:opacity-100`,
                                    item.tab.id === activeId ? `` : `opacity-0 group-hover/tab:opacity-100 @max-[5.5rem]:hidden`,
                                    // Beside the way back there is less room: the title has it, and the window its own ×.
                                    comesBack(item.tab) && `@max-[10rem]:hidden`,
                                )
                            "
                            :aria-label="t(`browsers.browsers.closeTab`)"
                            v-tooltip.bottom="t(`browsers.browsers.closeTab`)"
                            @click="close(item.tab)"
                        >
                            <Icon name="times" class="text-3xs" />
                        </button>
                        <span class="tab-rule" aria-hidden="true" />
                    </div>
                </template>
            </TransitionGroup>
        </div>

        <!-- Always here: a browser never hides the way to a new tab, whatever the window in front is doing. One press
             is a web tab, as in every browser; the chevron beside it is the launcher, with everything else this view
             can show (the apps, the desktop). It was the + itself once, which made the commonest press a menu. -->
        <!-- Under a finger the pair stand apart at 32px each: the chevron's 20px, tucked 4px under the +, took the + press
             itself, since its 44px touch target (`touch-target`) reached past the middle of the + beside it. -->
        <button
            type="button"
            :class="ui.iconButton({ size: coarse ? `lg` : `md`, round: true }, 'relative self-center')"
            :aria-label="newTabNote === undefined ? t(`browsers.browsers.newTab`) : `${t(`browsers.browsers.newTab`)}, ${newTabNote.note}`"
            v-tooltip.bottom="newTabNote === undefined ? t(`browsers.browsers.newTab`) : { title: t(`browsers.browsers.newTab`), note: newTabNote.note }"
            @click="emit('quickOpen')"
        >
            <Icon name="plus" class="text-xs" />
            <ViewBadgeChip v-if="newTabNote" :badge="{ count: newTabNote.count }" class="tab-waits pointer-events-none absolute -end-1 -top-0.5" aria-hidden="true" />
        </button>
        <button
            v-if="launcher"
            type="button"
            :class="ui.iconButton({ size: coarse ? `lg` : `xs`, round: true }, coarse ? `self-center` : `-ml-1 self-center`)"
            aria-haspopup="menu"
            :aria-label="t(`browsers.launcher.more`)"
            v-tooltip.bottom="t(`browsers.launcher.more`)"
            @click="emit('open', $event.currentTarget as HTMLElement)"
        >
            <Icon name="chevron-down" class="text-3xs" />
        </button>

        <!-- The empty run of strip past the last tab: where a double-click opens another, as in any browser. -->
        <div class="min-w-4 flex-1 self-stretch" @dblclick="emit('quickOpen')" />

        <!-- The strip's far end, where a browser keeps its list of everything open. -->
        <slot name="end" />

        <ContextMenu ref="menu" :model="menuItems" :min-width="14" />
    </div>
</template>

<style scoped>
/* PSEUDO-ELEMENTS, SIBLING STATE AND TRANSITION CLASSES, which no utility on the template can reach: the ring round a tab
   in a window of its own, the hairline between tabs that steps aside for whichever one is selected or under the pointer (read off the NEXT tab through `:has()`), and the classes Vue's
   TransitionGroup puts on a tab as it grows in and folds away. */
.browser-tab {
    max-width: 15rem;
}

/* A count on the strip: small enough to leave the + it stands on whole, its ring the strip's own ground. */
.tab-waits {
    font-size: 0.5rem;
    --ui-tile-ground: var(--color-canvas);
}

/* A tab under the pointer previews the lifted one at half strength. */
.browser-tab:not([data-selected="true"], [data-out], .tab-carried):hover {
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    background: color-mix(in srgb, var(--color-card) 55%, transparent);
}

/* The seam between two runs (the pins and the web pages, one window's pages and the next's): a full-height hairline on
   the leading edge of whatever starts the new run, kept even while a neighbour is selected, since it marks a group
   rather than a gap between two tabs. */
:is(.browser-tab, .browser-group)[data-seam="true"] {
    margin-left: 0.5rem;
}

:is(.browser-tab, .browser-group)[data-seam="true"]::before {
    content: "";
    position: absolute;
    top: 0.375rem;
    bottom: 0.375rem;
    left: -0.3125rem;
    width: 1px;
    background: var(--color-line-strong);
}

/* IN A WINDOW OF ITS OWN: closed on every side, and clear of the strip's foot, which a tab of this window's runs into. Lit
   while that window has the keyboard. */
.browser-tab[data-out]::after {
    content: "";
    position: absolute;
    inset: 0.1875rem 0.1875rem;
    border-radius: var(--radius-md);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-content) 45%, transparent);
    pointer-events: none;
    transition: box-shadow 160ms ease;
}

.browser-tab[data-out]:hover::after {
    background: color-mix(in srgb, var(--color-content) 4%, transparent);
}

.browser-tab[data-out="front"]::after {
    box-shadow: inset 0 0 0 1px var(--color-primary-500);
}

.tab-rule {
    position: absolute;
    top: 0.5rem;
    right: 0;
    bottom: 0.5rem;
    width: 1px;
    background: var(--color-line);
}

/* The hairline after a tab steps aside for the selected tab, one with a ring of its own and the one under the pointer, on
   either side of it, and after the last tab of a run, where a seam or the + follows. */
.browser-tab:is([data-selected="true"], [data-out], :hover) .tab-rule,
.browser-tab:has(+ .browser-tab:is([data-selected="true"], [data-out], :hover)) .tab-rule,
.browser-tab:not(:has(+ .browser-tab)) .tab-rule,
.browser-tab:has(+ [data-seam="true"]) .tab-rule {
    display: none;
}

/* A page that answers at once has its icon throughout; one that does not turns in its place. */
.tab-icon-waits {
    animation: tab-icon-goes 120ms ease 250ms forwards;
}

.tab-spinner {
    opacity: 0;
    animation: tab-spinner-comes 120ms ease 250ms forwards;
}

@keyframes tab-icon-goes {
    to {
        opacity: 0;
    }
}

@keyframes tab-spinner-comes {
    to {
        opacity: 1;
    }
}

/* A tab carried along its run rides over its neighbours, which step aside smoothly as it passes them. By `translate`,
   never `transform`: that one is TransitionGroup's, which clears it off a tab each time the strip is drawn. */
.tab-carried {
    z-index: 10;
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
    background: var(--color-card);
    box-shadow: 0 1px 6px color-mix(in srgb, var(--color-content) 18%, transparent);
    cursor: grabbing;
}

.tab-stepping {
    transition: translate 150ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.tab-enter-active,
.tab-leave-active {
    overflow: hidden;
    transition:
        max-width 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
        min-width 200ms cubic-bezier(0.2, 0.8, 0.2, 1),
        opacity 160ms ease;
}

.tab-enter-from,
.tab-leave-to {
    min-width: 0;
    max-width: 0;
    opacity: 0;
}

/* Each by its own name, or Vue marks `:root` as this component's and none of them matches. */
:root[data-motion="reduced"] .tab-enter-active,
:root[data-motion="reduced"] .tab-leave-active,
:root[data-motion="reduced"] .tab-stepping {
    transition: none;
}
</style>
