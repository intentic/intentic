<!-- The browser's tab strip: the selected tab stands on a plate of its own with the strip all round it, the same whether
     a bar is under the strip or the page itself, the others sit on the strip with a hairline between them, each shrinks as more
     open, and the + rides right after the last, always there. The lifted shape is one piece that slides from tab to tab
     rather than a background that jumps, and as a tab opens or closes all of the strip moves as one (strip/stripMotion.ts).
     Closed by a press on the strip, the others keep their width until the pointer leaves it, so that nothing before the closed
     one moves and the × of the next is under the pointer. Middle-click closes
     a tab and double-clicking the empty strip opens one, the two gestures a browser's own strip answers to. Double-clicking a
     tab the reader may pin (`pin`) pins it or lets it go, as it keeps a file's tab in the Workspace; both answer on all of a tab
     at any width, a pinned one's too, which has room for no button. What a tab has no button for its hover says. Pinned tabs
     (a live app, the desktop, a window on it) lead, set off from the web pages by a hairline. When the web pages come
     from more than one window, each window's run of tabs opens with a small mark of whose it is. A web page shows
     its site's icon at rest and a speaker while it plays sound (pressed, it mutes); a right-click opens the tab's own
     menu, whose rows the caller gives; and a tab is dragged along its own window's run to a new place, or, where the
     caller has somewhere to put it (`carrier`), off the strip. What stood over its page can be folded into the tab in front
     (`folded`), which has an arrow then. TABS SIDE BY SIDE STAND HERE AS ONE (`split`): one shape with
     a segment for each, lifted together, each pressed, closed and pulled out by itself, and the selected one of them on the
     kit's plate. The seam between two holds them: dragged it moves them all, double-clicked it lets them go. A tab held over
     another (`joins`) comes to stand as one with it, and is drawn so before it is let go. What a tab IS stays the caller's:
     this draws, it decides nothing. -->
<script setup lang="ts">
import { ContextMenu, Icon, SandboxLogo, type TipWay, type TooltipValue, ui, useDevice, vMiddleclick } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, type StyleValue, watch } from "vue";
import { useT } from "@intentic/ui/i18n";
import { swallowRest } from "../../lib/swallowClick";
import { wheelSideways } from "../../lib/wheelSideways";
import { type Point, type StripCarrier, useStripCarry } from "./strip/stripCarry";
import { useStripKept } from "./strip/stripKept";
import { LEAVING, useStripMotion } from "./strip/stripMotion";
import type { StripSide } from "./strip/stripPlace";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import AccountMark from "./strip/AccountMark.vue";
import StripLift from "./strip/StripLift.vue";
import { placeInUnit, runOf, stripItems, type StripGroup, type StripTab, unitOf } from "./stripTab";

const {
    tabs,
    activeId,
    menuOf,
    carrier,
    joins,
    launcher = true,
    newTabNote,
    newTabOpen = undefined,
} = defineProps<{
    tabs: readonly StripTab[];
    activeId: string | undefined;
    // A tab's own menu, read when it is right-clicked; none for a tab that has nothing to offer.
    menuOf?: ((tab: StripTab) => MenuItem[]) | undefined;
    // What takes a tab dragged off the strip; without one, a tab goes no further than its run.
    carrier?: StripCarrier<StripTab> | undefined;
    // Whether a tab could stand as one with another, held over it; without one, none is joined on the strip.
    joins?: ((tab: StripTab, by: StripTab) => boolean) | undefined;
    // The launcher's chevron beside the +; none where a web tab is all there is to open (the person's own browser).
    launcher?: boolean;
    // What a new tab has for the reader that nothing on the strip shows: the + wears its count.
    newTabNote?: { readonly count: number; readonly note: string } | undefined;
    // Whether the list the + opens is up, where it opens one and no tab at once.
    newTabOpen?: boolean | undefined;
}>();

// `quickOpen` is a web tab straight away, what a browser's + and a double-click on its strip both do; `open` is the
// launcher's chevron beside the +, handed its own button so a menu can hang off it. `pickGroup` is a window's label,
// which puts that window in front.
const emit = defineEmits<{
    pick: [tab: StripTab];
    close: [tab: StripTab];
    // Pressed twice: pinned, it is let go, and otherwise pinned.
    pin: [tab: StripTab];
    pickGroup: [group: StripGroup];
    open: [anchor: HTMLElement];
    quickOpen: [];
    // Its speaker pressed: silence it, or let it be heard again.
    mute: [tab: StripTab];
    // Dragged along its run (runOf), with those it stands as one with, and let go after `to` of that run's other tabs.
    move: [tab: StripTab, to: number];
    // The same of one pulled out of those it stood as one with, which stay.
    part: [tab: StripTab, to: number];
    // Let go next to another, to stand as one with it from now on, or at another place of those it stands with.
    join: [tab: StripTab, by: StripTab, side: StripSide];
    // The seam between it and the one before it double-clicked: all that stand as one with it are to be by themselves.
    separate: [tab: StripTab];
}>();

const t = useT();
// A finger needs the new-tab pair apart (the template, by the + press).
const { coarse } = useDevice();

const stripEl = ref<HTMLElement | undefined>();
// The +, for what hangs off it.
const plus = ref<HTMLElement | undefined>();
defineExpose({ plus });

// The lifted shape under what is in front: where it sits, read off the tabs themselves, and whether moving it animates. Not
// on its first placement, which would otherwise slide in from the strip's left edge as the view opens.
const indicator = ref<{ left: number; width: number } | undefined>();
const gliding = ref(false);

// A tab on its way out still carries the mark it had; the shape goes to the one staying.
const SELECTED = `.browser-tab[data-selected="true"]:not([${LEAVING}])`;

const FRONT = `.browser-tab[data-front="true"]:not([${LEAVING}])`;

// So narrow that a tab no longer shows its name (the template's 4.5rem), which is when a list of them is worth a press. Wide
// enough again a little later than that: the press takes room of theirs.
const crowded = ref(false);
const NAMELESS_REM = 4.5;
const NAMED_REM = 5.25;
const crowds = (): boolean => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const least = (crowded.value ? NAMED_REM : NAMELESS_REM) * rem;
    const named = stripEl.value?.querySelectorAll<HTMLElement>(`.browser-tab:not([data-compact], [${LEAVING}])`) ?? [];
    return [...named].some((tab) => tab.offsetWidth > 0 && tab.offsetWidth <= least);
};

const measure = (): void => {
    carry.changed();
    const front = [...(stripEl.value?.querySelectorAll<HTMLElement>(FRONT) ?? [])];
    const [first, last] = [front[0], front.at(-1)];
    indicator.value =
        first === undefined || last === undefined
            ? undefined
            : { left: first.offsetLeft, width: last.offsetLeft + last.offsetWidth - first.offsetLeft };
    crowded.value = crowds();
};

// Keeps the selected tab in view, so a crowded strip can't leave the page on screen off it: as tabs come and go, and as
// the strip narrows under them.
const reveal = (): void => stripEl.value?.querySelector(SELECTED)?.scrollIntoView({ block: `nearest`, inline: `nearest` });

const motion = useStripMotion({
    strip: () => stripEl.value,
    rest: async () => {
        measure();
        // A list of them may have come beside the +, or gone, with the room that takes.
        await nextTick();
        measure();
        reveal();
    },
    lift: () => indicator.value,
    isCarrying: () => carry.busy(),
    moved: () => carry.busy() && carry.changed(),
});

const { kept, closes, stands, letGo } = useStripKept(
    tabs.map((tab) => tab.id),
    (gone, last) => {
        const [strip, el] = [stripEl.value, tabEl(gone)];
        const wide = tabs.flatMap((tab) => {
            const stays = tab.compact === true ? undefined : tabEl(tab.id);
            return stays === null || stays === undefined ? [] : [[tab.id, motion.widthOf(stays)] as const];
        });
        return {
            widths: new Map(wide),
            lost: el === null || el === undefined ? 0 : motion.widthOf(el),
            last,
            scroll: { at: strip?.scrollLeft ?? 0, shown: strip?.clientWidth ?? 0, all: strip?.scrollWidth ?? 0 },
        };
    },
);
// One that comes from another window is shown at the strip's end, which has to be in sight for that.
watch(
    () => tabs.find((tab) => tab.arriving === true)?.id,
    async (id) => {
        await nextTick();
        if (id === undefined) {
            reveal();
        } else {
            tabEl(id)?.scrollIntoView({ block: `nearest`, inline: `end` });
        }
    },
);

// What stands on the strip, and how. Before it is drawn, and again once it is.
watch(
    () => tabs.map((tab) => `${tab.key ?? tab.id}/${tab.split ?? ``}/${tab.compact === true}/${tab.pinned}/${tab.group?.id ?? ``}`).join(` `),
    async () => {
        motion.before();
        stands(tabs.map((tab) => tab.id));
        await nextTick();
        await motion.play();
    },
);
watch(kept, async (now) => {
    if (now === undefined) {
        motion.before();
        await nextTick();
        await motion.play();
    }
});
watch(
    () => activeId,
    async () => {
        // Picked while the strip is on its way, the shape goes there with it.
        const isOnWay = motion.playing.value;
        if (isOnWay) {
            motion.before();
        }
        await nextTick();
        if (isOnWay || motion.playing.value) {
            await motion.play();
        } else {
            measure();
            reveal();
        }
    },
);
watch(
    () => tabs,
    () => carry.settled(),
);

let resize: ResizeObserver | undefined;
onMounted(() => {
    measure();
    resize = new ResizeObserver(() => {
        // As wide as what is on it, the strip is another size in every frame of that.
        if (!motion.playing.value) {
            measure();
            reveal();
        }
    });
    if (stripEl.value !== undefined) {
        resize.observe(stripEl.value);
    }
    // The first placement has painted; from here on the shape glides.
    requestAnimationFrame(() => (gliding.value = true));
});
onBeforeUnmount(() => {
    resize?.disconnect();
});

const close = (tab: StripTab): void => {
    if (tab.closable) {
        closes(tab.id, stripEl.value?.matches(`:hover`) === true);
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

const tabEl = (id: string): HTMLElement | null | undefined =>
    stripEl.value?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]:not([${LEAVING}])`);
const tabOf = (id: string): StripTab | undefined => tabs.find((tab) => tab.id === id);
const onTab = (does: ((tab: StripTab, at: Point) => void) | undefined) => (id: string, at: Point) => {
    const tab = tabOf(id);
    if (tab !== undefined) {
        does?.(tab, at);
    }
};
const carry = useStripCarry({
    strip: () => stripEl.value,
    bar: () => stripEl.value?.closest<HTMLElement>(`[data-window-bar]`),
    boxOf: (id) => {
        const tab = tabEl(id);
        return tab === null || tab === undefined ? undefined : { offset: tab.offsetLeft, width: tab.offsetWidth };
    },
    standing: () => tabs.map((tab) => ({ id: tab.id, unit: unitOf(tabs, tab.id)[0]?.id ?? tab.id })),
    runOf: (id, alone) => runOf(tabs, id, alone).map((tab) => tab.id),
    joins: (id, by) => {
        const [tab, other] = [tabOf(id), tabOf(by)];
        return tab !== undefined && other !== undefined && joins?.(tab, other) === true;
    },
    carrier: () =>
        carrier === undefined
            ? undefined
            : {
                  over: onTab(carrier.over),
                  back: carrier.back,
                  drop: onTab(carrier.drop),
                  joins: (id, by, side) => {
                      const [tab, other] = [tabOf(id), tabOf(by)];
                      if (tab !== undefined && other !== undefined) {
                          carrier.joins?.(tab, other, side);
                      }
                  },
                  apart: carrier.apart,
              },
    moved: (id, to) => {
        const tab = tabOf(id);
        if (tab !== undefined) {
            emit(`move`, tab, to);
        }
    },
    parted: (id, to) => {
        const tab = tabOf(id);
        if (tab !== undefined) {
            emit(`part`, tab, to);
        }
    },
    joined: (id, { by, side }) => {
        const [tab, other] = [tabOf(id), tabOf(by)];
        if (tab !== undefined && other !== undefined) {
            emit(`join`, tab, other, side);
        }
    },
    pressed: (id, whole) => {
        const tab = tabOf(id);
        if (tab !== undefined) {
            (whole ? onSeam : pick)(tab);
        }
    },
});
const onPress = (event: PointerEvent, tab: StripTab): void => {
    // Its close and its speaker are pressed and never dragged by, or a hand that shakes on one does nothing at all.
    const on = event.target instanceof Element ? event.target.closest(`button`) : null;
    if (tab.movable === true && (on === null || on.role === `tab`)) {
        carry.press(event, tab.id);
    }
};
// Pressed twice from behind, a tab is picked once: it is in front by the second, and a press there may do something else
// (`folded`).
let cameBy: string | undefined;
// The tab that had the first of two presses. A press that moves the strip (a × that closes its tab) brings another under the
// pointer, and the second one on that is no double-click of it.
let firstOn: string | undefined;
const onClick = ({ target, detail }: MouseEvent): void => {
    if (detail < 2) {
        cameBy = undefined;
        const name = target instanceof Element ? target.closest(`[role="tab"]`) : null;
        firstOn = name?.closest<HTMLElement>(`[data-tab-id]`)?.dataset[`tabId`];
    }
};
const pick = (tab: StripTab, press = 1): void => {
    if (press < 2) {
        cameBy = tab.id === activeId ? undefined : tab.id;
    } else if (cameBy === tab.id || (tab.pin !== undefined && firstOn === tab.id)) {
        return;
    }
    emit(`pick`, tab);
};
// It goes elsewhere on the strip by that, and a third press would be on whatever is there then.
const onTwice = (tab: StripTab): void => {
    if (tab.pin !== undefined && firstOn === tab.id) {
        swallowRest();
        emit(`pin`, tab);
    }
};
// The strip as it would be, let go now: what a tab is drawn as one with while one is carried in among them, or out.
const drawn = computed((): readonly StripTab[] =>
    carry.busy() ? carry.standing().flatMap(({ id, unit }) => tabs.filter((tab) => tab.id === id).map((tab) => ({ ...tab, split: unit }))) : tabs,
);
const isLoose = (id: string): boolean => carry.carrying(id) && !carry.docked();
// One under the pointer by itself is whole, wherever it is about to stand.
const shapeOf = (tab: StripTab): ReturnType<typeof placeInUnit> => {
    const unit = unitOf(drawn.value, tab.id);
    return isLoose(tab.id) && !unit.every((one) => carry.carrying(one.id))
        ? undefined
        : placeInUnit(drawn.value, unit.find((one) => one.id === tab.id) ?? tab);
};
// The seam before a tab, where one that stands as one with it is.
const hasSeam = (tab: StripTab): boolean => [`middle`, `last`].includes(placeInUnit(tabs, tab) ?? ``);
const onSeam = (tab: StripTab): void => {
    if (!front.value.has(tab.id)) {
        emit(`pick`, tab);
    }
};
// By a third press the two have moved apart, and what is under the pointer is the close of one.
const letApart = (tab: StripTab): void => {
    swallowRest();
    emit(`separate`, tab);
};
// One carried goes past the last tab over the rest of the bar, uncut, unless there are more tabs than are in sight: those
// stay in their own stretch.
const roams = ref(false);
watch(
    () => carry.busy(),
    (on) => {
        const strip = stripEl.value;
        roams.value = on && strip !== undefined && strip.scrollWidth <= strip.clientWidth;
    },
);
// What is in front, one tab or a few side by side.
const front = computed(() => new Set(unitOf(tabs, activeId).map((tab) => tab.id)));
// Where the selected tab, squeezed, gives up its glyph: for its name, and by itself for good. On the plate it has the glyph back
// once the name is gone too, or the plate would have nothing on it.
const glyphGoes = (tab: StripTab): string => {
    if (tab.id !== activeId || !tab.closable || tab.compact === true) {
        return ``;
    }
    return front.value.size > 1 ? `@max-[5.5rem]:@min-[4.5rem]:hidden` : `@max-[5.5rem]:hidden`;
};
// Where the lifted shape is: under what would be in front, let go now.
const lift = computed(() => {
    const ids = unitOf(drawn.value, activeId).map((tab) => tab.id);
    const span = carry.spanOf(ids);
    const alone = ids.length === 1;
    return span === undefined
        ? { at: indicator.value, alone, glides: gliding.value && !motion.playing.value }
        : { at: span, alone, glides: gliding.value && !ids.every(isLoose) };
});
// Drawn aside for one that is carried, and no wider than the pointer that closed one found it.
const styleOf = ({ id }: StripTab): StyleValue => {
    const [aside, width] = [carry.shiftOf(id), kept.value?.widths.get(id)];
    return [aside === 0 ? undefined : { translate: `${aside}px` }, width === undefined ? undefined : { "--tab-kept": `${width}px` }];
};
// What it does by a press that nothing on it shows: pinning, and closing where its × has no room.
const waysOf = (tab: StripTab): readonly TipWay[] => [
    ...(tab.pin === undefined
        ? []
        : [{ label: tab.pin === `on` ? t(`browsers.browsers.unpin`) : t(`browsers.browsers.pin`), press: t(`browsers.browsers.doubleClick`) }]),
    ...(tab.closable && (tab.compact === true || crowded.value) ? [{ label: t(`ui.action.close`), press: t(`browsers.browsers.middleClick`) }] : []),
];
// What a tab says of itself under the pointer; nothing while one is carried over it.
const hoverOf = (tab: StripTab): TooltipValue => {
    if (carry.busy() || carry.lifted.value !== undefined) {
        return undefined;
    }
    const note = tab.compact === true ? tab.account?.name : tab.note;
    const ways = waysOf(tab);
    return tab.compact !== true && (note ?? ``) === `` && ways.length === 0 ? undefined : { title: tab.label, note, ways };
};
</script>

<template>
    <!-- The tabs scroll on their own once even their narrowest no longer fit, so the + after them never scrolls away. -->
    <!-- A tab is as high as the bar it is in, whatever is drawn of it: at the top of a screen, a pointer thrown there is on it. -->
    <div class="@container/strip flex min-w-0 flex-1 items-stretch self-stretch" @pointerleave="letGo">
        <!-- a browser's page tabs, each closable, dragged and lifted onto the page: documents, not the parts of one view.
             Nothing here is words to pick out, which a press beside a tab's own button and dragged over names would do. -->
        <div
            ref="stripEl"
            role="tablist"
            class="scrollbar-none relative flex min-w-0 select-none items-stretch px-2"
            :class="roams ? `` : `overflow-x-auto overflow-y-hidden`"
            :style="kept === undefined || kept.room === 0 ? undefined : { paddingRight: `calc(0.5rem + ${kept.room}px)` }"
            @wheel="wheelSideways($event, stripEl)"
            @click.capture="onClick"
        >
            <StripLift v-if="lift.at" :at="lift.at" :alone="lift.alone" :glide="lift.glides" />
            <TransitionGroup :css="false" @leave="motion.leave">
                <template v-for="item in items" :key="item.key">
                    <!-- A window's mark: whose tabs follow, and the one press that puts that window in front. A glyph or
                         a letter, never the name: a name stood longer than the tabs it introduced and pushed them along
                         the strip. The name, who has the window and its tabs are the hover's; a dot only when the
                         window wants a look (asking for help, an agent at work in it). -->
                    <button
                        v-if="item.kind === `label`"
                        type="button"
                        :data-seam="item.seam"
                        class="browser-group group/mark relative flex shrink-0 cursor-pointer items-center px-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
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
                                    : 'text-subtle group-hover/mark:bg-overlay group-hover/mark:text-content'
                            "
                        >
                            <Icon v-if="item.group.mark.kind === `icon`" :name="item.group.mark.icon" data-select-glyph class="text-xs" />
                            <template v-else>{{ item.group.mark.letter }}</template>
                            <span v-if="item.group.dot" :class="ui.dot({ cut: `canvas` }, `absolute -right-0.5 -top-0.5`, item.group.dot)" />
                        </span>
                    </button>
                    <!-- The tab and its close are siblings, not nested: a button cannot hold one. -->
                    <div
                        v-else
                        :data-selected="item.tab.id === activeId"
                        :data-seam="item.seam"
                        :data-tab-id="item.tab.id"
                        :data-front="front.has(item.tab.id)"
                        :data-compact="item.tab.compact === true ? `` : undefined"
                        :data-shared="placeInUnit(tabs, item.tab) === undefined ? undefined : ``"
                        :data-unit="shapeOf(item.tab)"
                        :data-joining="carry.joining(item.tab.id) || item.tab.arriving === true ? `` : undefined"
                        class="browser-tab group/tab @container relative isolate flex items-center transition-colors"
                        :class="[
                            item.tab.compact === true ? 'w-10 shrink-0' : 'w-48 min-w-14 shrink',
                            item.tab.id === activeId ? 'text-content' : 'text-muted hover:text-content',
                            carry.carrying(item.tab.id)
                                ? carry.docked()
                                    ? 'tab-carried tab-stepping'
                                    : 'tab-carried'
                                : carry.busy()
                                  ? 'tab-stepping'
                                  : '',
                            carry.lifted.value === item.tab.id ? 'opacity-45' : '',
                        ]"
                        :style="styleOf(item.tab)"
                        v-middleclick="() => close(item.tab)"
                        @pointerdown="onPress($event, item.tab)"
                        @contextmenu.prevent="openMenu($event, item.tab)"
                    >
                        <span class="tab-ground" aria-hidden="true" />
                        <!-- What holds two that stand as one: over the line between them, and a little of either. -->
                        <span
                            v-if="hasSeam(item.tab)"
                            class="tab-seam group/seam"
                            aria-hidden="true"
                            v-tooltip.bottom="
                                carry.busy() || carry.lifted.value !== undefined
                                    ? undefined
                                    : { title: t(`browsers.browsers.seam`), note: t(`browsers.browsers.doubleClick`) }
                            "
                            @pointerdown.stop="item.tab.movable === true && carry.press($event, item.tab.id, true)"
                            @click.stop="onSeam(item.tab)"
                            @dblclick.stop="letApart(item.tab)"
                        />
                        <button
                            type="button"
                            role="tab"
                            :aria-selected="item.tab.id === activeId"
                            :aria-expanded="item.tab.folded?.open"
                            class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch rounded-lg pl-3 pr-1 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-6 focus-visible:outline-primary-500 @max-[4.5rem]:justify-center @max-[4.5rem]:px-0"
                            :aria-label="item.tab.compact === true ? [item.tab.label, item.tab.account?.name].filter(Boolean).join(`, `) : undefined"
                            v-tooltip.bottom="hoverOf(item.tab)"
                            @click="pick(item.tab, $event.detail)"
                            @dblclick="onTwice(item.tab)"
                        >
                            <!-- Squeezed, a tab gives up what a browser's does: the selected one its glyph and then its title, keeping
                                 its close; the rest their title, keeping the glyph that still says what each is. -->
                            <!-- The site's own icon, inline from the sandbox: drawing it asks nothing of the site. -->
                            <span v-if="item.tab.favicon !== undefined" class="relative size-4 shrink-0" :class="glyphGoes(item.tab)">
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
                                :class="glyphGoes(item.tab)"
                            >
                                <SandboxLogo :image="item.tab.place.image" :name="item.tab.place.name" />
                            </span>
                            <Icon
                                v-else
                                :name="item.tab.icon"
                                :spin="item.tab.spin === true"
                                class="shrink-0 text-2xs"
                                :class="[item.tab.tint, glyphGoes(item.tab)]"
                            />
                            <!-- Never given up: it says which of two tabs of one site this is. -->
                            <AccountMark v-if="item.tab.account" :account="item.tab.account" class="-ml-1" />
                            <span data-select-title class="min-w-0 flex-1 truncate @max-[4.5rem]:sr-only">{{ item.tab.label }}</span>
                            <span v-if="item.tab.account" class="sr-only">, {{ item.tab.account.name }}</span>
                            <span v-if="item.tab.kind" class="sr-only">, {{ item.tab.kind }}</span>
                            <span
                                v-if="item.tab.folded"
                                class="relative flex shrink-0 text-muted"
                                :class="item.tab.compact === true ? `-ml-1.5` : ``"
                            >
                                <Icon name="chevron-down" class="text-2xs transition-transform" :class="item.tab.folded.open ? `rotate-180` : ``" />
                                <template v-if="item.tab.folded.news">
                                    <span :class="ui.dot({ tone: `primary` }, `absolute inset-x-0 -top-1.5 mx-auto`)" aria-hidden="true" />
                                    <span class="sr-only">, {{ item.tab.folded.news }}</span>
                                </template>
                            </span>
                        </button>
                        <!-- The window's picture is being recorded, and this tab is what it shows. -->
                        <span
                            v-if="item.tab.recording === true"
                            :class="ui.dot({ tone: `danger`, live: true }, `@max-[6.5rem]:hidden`)"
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
                            :class="
                                ui.iconButton(
                                    { size: `xs`, round: true, ...(item.tab.sound === `muted` ? { tone: `muted` } : {}) },
                                    `@max-[6.5rem]:hidden`,
                                )
                            "
                            :aria-label="item.tab.sound === `muted` ? t(`browsers.browsers.unmuteTab`) : t(`browsers.browsers.muteTab`)"
                            :aria-pressed="item.tab.sound === `muted`"
                            v-tooltip.bottom="item.tab.sound === `muted` ? t(`browsers.browsers.unmuteTab`) : t(`browsers.browsers.playingAudio`)"
                            @click="emit('mute', item.tab)"
                        >
                            <Icon :name="item.tab.sound === `muted` ? `volume-off` : `volume-up`" class="text-3xs" />
                        </button>
                        <button
                            v-if="item.tab.closable && item.tab.compact !== true"
                            type="button"
                            :class="
                                ui.iconButton(
                                    { size: `xs`, round: true },
                                    `mr-1.5 focus-visible:opacity-100`,
                                    item.tab.id === activeId
                                        ? ``
                                        : front.has(item.tab.id)
                                          ? `@max-[5.5rem]:hidden`
                                          : `opacity-0 group-hover/tab:opacity-100 @max-[5.5rem]:hidden`,
                                )
                            "
                            :aria-label="t(`browsers.browsers.closeTab`)"
                            v-tooltip.bottom="{ title: t(`browsers.browsers.closeTab`), keys: t(`browsers.browsers.middleClick`) }"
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
            ref="plus"
            type="button"
            :class="ui.iconButton({ size: coarse ? `lg` : `md`, round: true, on: newTabOpen === true }, 'relative self-center')"
            :aria-haspopup="newTabOpen === undefined ? undefined : `dialog`"
            :aria-expanded="newTabOpen"
            :aria-label="newTabNote === undefined ? t(`browsers.browsers.newTab`) : `${t(`browsers.browsers.newTab`)}, ${newTabNote.note}`"
            v-tooltip.bottom="
                newTabOpen === true
                    ? undefined
                    : newTabNote === undefined
                      ? t(`browsers.browsers.newTab`)
                      : { title: t(`browsers.browsers.newTab`), note: newTabNote.note }
            "
            @click="emit('quickOpen')"
        >
            <Icon name="plus" class="text-xs" />
            <ViewBadgeChip
                v-if="newTabNote"
                :badge="{ count: newTabNote.count }"
                class="tab-waits pointer-events-none absolute -end-1 -top-0.5"
                aria-hidden="true"
            />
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
        <!-- What is open by its name, which the caller draws, for a strip with more on it than names have room for. -->
        <slot name="list" :crowded="crowded" />

        <!-- The empty run of strip past the last tab: where a double-click opens another, as in any browser. -->
        <div class="min-w-4 flex-1 select-none self-stretch" @dblclick="emit('quickOpen')" />

        <!-- The strip's far end, where a browser keeps its list of everything open. -->
        <slot name="end" />

        <ContextMenu ref="menu" :model="menuItems" :min-width="14" />
    </div>
</template>

<style scoped>
/* PSEUDO-ELEMENTS, SIBLING STATE AND TRANSITION CLASSES, which no utility on the template can reach: what a tab stands on by
   where it is among those that stand as one, and the plate under the selected one of them, the hairline between tabs that steps
   aside for whichever one is in front or under the pointer (read off the NEXT tab through `:has()`), and what a tab that is
   closed goes away as (strip/stripMotion.ts). */
.browser-tab {
    max-width: min(var(--tab-most, 12rem), var(--tab-kept, 100vw));
    --tab-start: var(--radius-lg);
    --tab-end: var(--radius-lg);
    --tab-gap-start: 1px;
    --tab-gap-end: 1px;
}

/* Those that stand as one are narrower than one by itself while there is room for all, and as narrow as any while there is
   not. Only their ends are round. */
.browser-tab[data-shared] {
    --tab-most: 9rem;
}

.browser-tab:is([data-unit="first"], [data-unit="middle"]) {
    --tab-end: 0px;
    --tab-gap-end: 0px;
}

.browser-tab:is([data-unit="last"], [data-unit="middle"]) {
    --tab-start: 0px;
    --tab-gap-start: 0px;
}

/* A count on the strip: small enough to leave the + it stands on whole, its ring the strip's own ground. */
.tab-waits {
    font-size: 0.5rem;
    --ui-tile-ground: var(--color-canvas);
}

/* WHAT A TAB THAT IS NOT IN FRONT STANDS ON, where it stands on anything: the size of the lifted shape (strip/StripLift.vue),
   clear of the strip's edges, and one with its neighbour's where the two stand as one. */
.tab-ground {
    position: absolute;
    z-index: -1;
    inset-block: 0.25rem;
    left: var(--tab-gap-start);
    right: var(--tab-gap-end);
    border-radius: var(--tab-start) var(--tab-end) var(--tab-end) var(--tab-start);
    pointer-events: none;
    /* With the words on it, which turn as slowly. */
    transition:
        background-color 150ms,
        box-shadow 150ms;
}

/* In front it has the lifted shape right under it, which one on its way out would dim. */
.browser-tab[data-front="true"] .tab-ground {
    transition: none;
}

/* Over others it is solid from the start, or their names are read through it. */
:is(.tab-carried, .browser-tab[data-passing]) .tab-ground {
    transition: box-shadow 150ms;
}

/* Behind, the ones that stand as one are on a faint tray. Fainter than the plate below, or a pair behind reads as on screen too. */
.browser-tab[data-unit][data-front="false"]:not(.tab-carried, [data-passing], [data-joining]) .tab-ground {
    background: color-mix(in srgb, var(--ui-light) 3.5%, transparent);
}

/* A tab under the pointer previews the lifted one at half strength, once that is not over it any more. */
.browser-tab[data-front="false"]:not(.tab-carried, [data-passing], [data-unlit], [data-joining]):hover .tab-ground {
    background: color-mix(in srgb, var(--color-card) 55%, transparent);
}

/* THE ONE THE ADDRESS BAR IS ABOUT, of those in front side by side (2026-12-29): on the plate every pick in the app stands on
   (utilities.css), inside the shape that lifts them all, as one by itself in front is that shape. So the strip has three steps:
   on the plate is in use, lifted is on screen beside it, neither is not on screen. The plate is laid twice, since once is too
   faint on a tab. Until then a line in the accent ran over its page, which the owner found loud and raw. */
.browser-tab[data-unit][data-selected="true"]:not([data-joining])::after {
    content: "";
    position: absolute;
    z-index: -1;
    inset: 0.4375rem 0.25rem;
    border-radius: calc(var(--radius-lg) - 0.1875rem);
    background: var(--ui-plate), var(--ui-plate);
    box-shadow: var(--ui-plate-shadow);
    pointer-events: none;
}

.browser-tab[data-unit][data-selected="true"] [data-select-title] {
    font-weight: 500;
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
    inset-block: 0.5rem;
    left: -0.3125rem;
    width: 1px;
    background: var(--color-line-strong);
}

.tab-rule {
    position: absolute;
    inset-block: 0.625rem;
    right: 0;
    width: 1px;
    background: var(--color-line);
}

/* The hairline after a tab steps aside for what is in front and the one under the pointer, on either side of it, and after the
   last tab of a run, where a seam or the + follows. Between two that stand as one it always is, but for beside the plate, whose
   edge is there already. */
.browser-tab:not([data-unit="first"], [data-unit="middle"]):is([data-front="true"], :hover) .tab-rule,
.browser-tab:not([data-unit="first"], [data-unit="middle"]):has(+ .browser-tab:is([data-front="true"], :hover)) .tab-rule,
.browser-tab:not(:has(+ .browser-tab)) .tab-rule,
.browser-tab:has(+ [data-seam="true"]) .tab-rule,
.browser-tab[data-unit][data-selected="true"] .tab-rule,
.browser-tab:has(+ .browser-tab[data-unit][data-selected="true"]) .tab-rule {
    display: none;
}

.browser-tab:is([data-unit="first"], [data-unit="middle"]) .tab-rule {
    background: var(--color-line-strong);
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
    cursor: grabbing;
}

.tab-carried .tab-ground {
    background: var(--color-card);
    box-shadow: 0 1px 6px color-mix(in srgb, var(--ui-light) 18%, transparent);
}

/* The one in use, carried by itself, has its plate along. */
.tab-carried[data-selected="true"]:not([data-unit]) .tab-ground {
    background: var(--ui-plate), var(--ui-plate), var(--color-card);
}

/* About to stand as one, or to come here from another window: in the colour of a place a tab is to be let go in, as over the
   page (split/BrowserStage.vue). */
.browser-tab[data-joining] .tab-ground {
    border: 1px solid var(--color-primary-500);
    background: color-mix(in oklab, var(--color-primary-500) 16%, var(--color-card));
    box-shadow: none;
}

.browser-tab[data-joining]:is([data-unit="first"], [data-unit="middle"]) .tab-ground {
    border-right-width: 0;
}

.browser-tab[data-joining]:is([data-unit="last"], [data-unit="middle"]) .tab-ground {
    border-left-width: 0;
}

/* The seam lights as a hand comes to it, as what two panes are drawn apart by does. */
.tab-seam {
    position: absolute;
    z-index: 1;
    inset-block: 0;
    left: -0.375rem;
    width: 0.75rem;
    cursor: grab;
}

.tab-seam::after {
    content: "";
    position: absolute;
    inset-block: 0.5625rem;
    left: 50%;
    width: 3px;
    translate: -50% 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-content) 50%, transparent);
    opacity: 0;
    scale: 1 0.4;
    transition:
        opacity 120ms ease 60ms,
        scale 120ms ease 60ms;
}

.tab-seam:hover::after {
    opacity: 1;
    scale: 1;
}

/* What is carried as one casts one shadow: each part's runs on under its neighbour and is cut between them, a pixel over the
   one before it, or a line of the strip is seen there while they are between two pixels. */
.tab-carried:is([data-unit="first"], [data-unit="middle"]) {
    --tab-gap-end: -8px;
}

.tab-carried:is([data-unit="last"], [data-unit="middle"]) {
    --tab-gap-start: -8px;
}

.tab-carried[data-unit="first"] {
    clip-path: inset(-8px 0 -8px -8px);
}

.tab-carried[data-unit="middle"] {
    clip-path: inset(-8px 0 -8px -1px);
}

.tab-carried[data-unit="last"] {
    clip-path: inset(-8px -8px -8px -1px);
}

.tab-stepping {
    transition: translate 150ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

/* A TAB THAT GOES is closed already: there is nothing to press or to carry on it. It goes as it was: under the pointer, or the
   last one, with the shape that lifted it. The line before it is the next one's too, and there is one. */
.browser-tab[data-leaving] {
    pointer-events: none;
}

.browser-tab[data-leaving][data-hovered] {
    color: var(--color-content);
}

.browser-tab[data-leaving][data-hovered] > button {
    opacity: 1;
}

.browser-tab[data-leaving][data-hovered][data-front="false"] .tab-ground {
    background: color-mix(in srgb, var(--color-card) 55%, transparent);
}

.browser-tab[data-leaving][data-lit] .tab-ground {
    background: var(--ui-plate), var(--ui-plate), var(--color-card);
    box-shadow: var(--ui-plate-shadow);
}

/* ONE THAT GOES PAST OTHERS to another place on the strip, pinned or let go, is over them on a ground of its own, as one carried
   there is: their names were to be read through it. */
.browser-tab[data-passing] {
    z-index: 10;
}

.browser-tab[data-passing] .tab-ground {
    background: var(--color-card);
}

.browser-tab[data-passing][data-selected="true"]:not([data-unit]) .tab-ground {
    background: var(--ui-plate), var(--ui-plate), var(--color-card);
}

[data-leaving][data-seam="true"] + [data-seam="true"]::before {
    opacity: 0;
}

.browser-tab:has(+ [data-leaving]:last-child) .tab-rule {
    display: none;
}

/* Each by its own name, or Vue marks `:root` as this component's and none of them matches. */
:root[data-motion="reduced"] .tab-stepping,
:root[data-motion="reduced"] .tab-seam::after {
    transition: none;
}
</style>
