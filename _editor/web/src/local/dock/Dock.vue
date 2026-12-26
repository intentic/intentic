<!-- THE DOCK OF INTENTIC OS'S SCREEN (2026-12-26): glass along its bottom with what the reader put there, each sandbox's logo,
     the views of its rail and its apps, a press away from anything. The app gives it the bottom of the screen while something
     is in it (its dock.rs), and a window of its own, whose lower part is that strip: the wallpaper goes on there, as the
     desktop does under the last window. Over the strip the window is seen and pressed through, but for what stands up out of
     it: the thing under the pointer, larger, its name, a menu.
     On a computer whose windows cannot be seen through, the window is that strip and no more: names are the system's own
     tooltips there, and a menu is drawn over the strip.
     A resource is moved by its logo, and dragged up out of the dock it goes. -->
<script setup lang="ts">
import { ContextMenu } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { lessMotion } from "@intentic/ui/motion";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { DockHost, DockOver, DockPress, DockShown, DockState } from "../../app/environments/localHost/dockHost";
import { carryFrom } from "../../lib/pointerCarry";
import DockGlass from "./DockGlass.vue";
import DockTile from "./DockTile.vue";
import { dockWidth, edgesOf, GAP, grown, PAD, placeAt, RULE, tileSize } from "./dockLayout";
import { type DockThing, useDockThings } from "./dockThings";

const { host } = defineProps<{ host: DockHost }>();

const t = useT();
const thingsOf = useDockThings();
const state = shallowRef<DockState>();
const resources = computed(() => state.value?.resources ?? []);
const strip = computed(() => state.value?.strip ?? 0);
const press = (asked: DockPress): void => void host.press(asked).catch((error: unknown) => console.warn(`dock: ${asked.do} failed`, error));

/* WHAT STANDS IN IT, with what is on its way there or out of it. */

interface Group {
    readonly key: string;
    readonly shown: DockShown | undefined;
    readonly things: readonly DockThing[];
    /** Not there yet, or about to be another's place. */
    readonly isGhost: boolean;
}

/** Carried here from another window, and one of its own carried along it or out of it. */
const over = shallowRef<DockOver>();
const lifted = shallowRef<{
    readonly shown: DockShown;
    readonly thing: DockThing;
    readonly left: number;
    readonly top: number;
    readonly x: number;
    readonly isOut: boolean;
}>();
const carriedId = computed(() => over.value?.id ?? lifted.value?.shown.id);

const still = computed(() => resources.value.filter((shown) => shown.id !== carriedId.value));
const groupOf = (shown: DockShown, isGhost = false): Group => ({
    key: `${shown.resource.kind}/${shown.id}`,
    shown,
    things: thingsOf(shown),
    isGhost,
});
const landing = ({ id, name, image }: DockOver): Group => {
    const known = resources.value.find((shown) => shown.id === id);
    const logo: DockThing = {
        kind: `logo`,
        key: `logo`,
        label: name,
        press: { do: `open`, resource: { kind: `sandbox`, id } },
        open: false,
        image: image ?? null,
    };
    return known === undefined ? { key: `sandbox/${id}`, shown: undefined, things: [logo], isGhost: true } : groupOf(known, true);
};

const screen = ref(window.innerWidth);
const tall = ref(window.innerHeight);
const onResize = (): void => {
    screen.value = window.innerWidth;
    tall.value = window.innerHeight;
};
/** Nothing of this window is over the strip. */
const isPlain = computed(() => tall.value <= strip.value);
/** The place what is carried has now, among those that stay. */
const slot = computed(() => {
    const x = over.value?.x ?? (lifted.value?.isOut === true ? undefined : lifted.value?.x);
    if (x === undefined) {
        return undefined;
    }
    const counts = still.value.map((shown) => thingsOf(shown).length);
    const size = tileSize(counts, screen.value);
    return placeAt(counts, size, x - (screen.value - dockWidth(counts, size)) / 2);
});
const groups = computed<readonly Group[]>(() => {
    const there = still.value.map((shown) => groupOf(shown));
    const carried = over.value === undefined ? (lifted.value === undefined ? undefined : groupOf(lifted.value.shown, true)) : landing(over.value);
    return carried === undefined || slot.value === undefined ? there : there.toSpliced(slot.value, 0, carried);
});
watch(slot, (to) => {
    if (over.value !== undefined && to !== undefined) {
        press({ do: `slot`, to });
    }
});

/* AS LARGE AS THE POINTER HAS IT. */

const counts = computed(() => groups.value.map((group) => group.things.length));
const size = computed(() => tileSize(counts.value, screen.value));
const width = computed(() => dockWidth(counts.value, size.value));
const pointer = ref<number>();
const along = (x: number): number => x - (screen.value - width.value) / 2;
const at = computed(() => (pointer.value === undefined || carriedId.value !== undefined ? undefined : along(pointer.value)));
const laid = computed(() => grown(counts.value, size.value, lessMotion() ? undefined : at.value));
const sizeOf = (group: number, index: number): number => laid.value.sizes[group]?.[index] ?? size.value;
/** What the pointer is on, by where it was before anything was larger, so nothing under it moves away from it. */
const pointed = computed(() => {
    const on = at.value;
    if (on === undefined || menu.value !== undefined) {
        return undefined;
    }
    for (const [group, edges] of edgesOf(counts.value, size.value).entries()) {
        const index = edges.findIndex((edge) => on >= edge - GAP / 2 && on < edge + size.value + GAP / 2);
        if (index !== -1) {
            return { group, index };
        }
    }
    return undefined;
});
/** Pressed wherever it is the one named: half way to the next, and down to the screen's edge, which stops the pointer. Its
 *  own box is that large, since WebKit has no press on what a button only draws outside itself. */
const pressable = computed(() => {
    const below = Math.max((strip.value - size.value) / 2, 0);
    return { padding: `${PAD}px ${GAP / 2}px ${below}px`, margin: `${-PAD}px ${-GAP / 2}px ${-below}px` };
});
const isPointed = (group: number, index: number): boolean => pointed.value?.group === group && pointed.value.index === index;
/** The app's word: a move may come to this page after the pointer has gone. */
let isHere = true;
const onPointer = (x: number | undefined): void => {
    isHere = x !== undefined;
    pointer.value = x;
};
const onMove = (event: PointerEvent): void => {
    const isOnStrip = strip.value > 0 && event.clientY >= window.innerHeight - strip.value;
    pointer.value = isHere && isOnStrip && event.pointerType !== `touch` ? event.clientX : undefined;
};

/* ONE OF ITS OWN, moved by its logo. */

/** This far over the strip, it is out of the dock. */
const OUT_PX = 24;
/** What its name takes up over it. */
const NAME_PX = 35;
const lift = (event: PointerEvent, group: Group, thing: DockThing): void => {
    const { shown } = group;
    if (shown === undefined || thing.kind !== `logo`) {
        return;
    }
    carryFrom(event, {
        move: ({ at: { x, y }, left, top }) => (lifted.value = { shown, thing, left, top, x, isOut: y < window.innerHeight - strip.value - OUT_PX }),
        end: (letGo) => {
            const { value: carried } = lifted;
            const to = slot.value;
            lifted.value = undefined;
            pointer.value = undefined;
            if (carried === undefined || letGo === undefined) {
                return;
            }
            if (carried.isOut) {
                press({ do: `remove`, resource: shown.resource });
            } else if (to !== undefined && state.value !== undefined) {
                // There at once, where the app has it a moment later.
                state.value = { ...state.value, resources: still.value.toSpliced(to, 0, shown) };
                press({ do: `move`, resource: shown.resource, to });
            }
        },
    });
};

/* ITS MENU. The app hands the keyboard over for it, and a menu closes as its window loses that: so the keyboard first. */

const contextMenu = useTemplateRef<{ show: (event: Event) => void }>(`contextMenu`);
const menu = shallowRef<DockShown>();
const menuItems = computed<MenuItem[]>(() => {
    const shown = menu.value;
    return shown === undefined
        ? []
        : [
              { label: t(`ui.action.open`), icon: `arrow-up-right`, command: () => press({ do: `open`, resource: shown.resource }) },
              { label: t(`local.dock.remove`), icon: `times`, command: () => press({ do: `remove`, resource: shown.resource }) },
          ];
});
const hasKeyboard = (): Promise<void> =>
    new Promise((resolve) => {
        if (document.hasFocus()) {
            resolve();
            return;
        }
        window.addEventListener(`focus`, () => resolve(), { once: true });
        setTimeout(resolve, 250);
    });
const openMenu = async (event: MouseEvent, shown: DockShown | undefined): Promise<void> => {
    if (shown === undefined) {
        return;
    }
    menu.value = shown;
    await host.reach(window.innerHeight, true).catch(() => undefined);
    await hasKeyboard();
    // From the bottom up where the strip is all there is.
    contextMenu.value?.show(isPlain.value ? new MouseEvent(`contextmenu`, { clientX: event.clientX, clientY: window.innerHeight }) : event);
};
const closeMenu = (): void => {
    menu.value = undefined;
    pointer.value = undefined;
    void host.reach(strip.value, false).catch(() => undefined);
};

/* ON SCREEN. */

const isUp = ref(false);
let stops: readonly (() => void)[] = [];
onMounted(async () => {
    window.addEventListener(`resize`, onResize);
    stops = [
        () => window.removeEventListener(`resize`, onResize),
        host.onState((said) => (state.value = said)),
        host.onOver((carried) => (over.value = carried)),
        host.onPointer(onPointer),
    ];
    state.value ??= await host.state();
    await nextTick();
    isUp.value = true;
    await host.reach(strip.value, false);
    await host.drawn();
});
onBeforeUnmount(() => stops.forEach((stop) => stop()));

const wallpaper = computed(() => ({ height: `${window.screen.height}px` }));
</script>

<template>
    <main class="fixed inset-0 overflow-hidden select-none" @pointermove="onMove" @contextmenu.prevent>
        <div
            class="dock-strip absolute inset-x-0 bottom-0 overflow-hidden bg-canvas"
            :class="isUp ? `` : `opacity-0`"
            :style="{ height: `${strip}px` }"
        >
            <div class="os-desktop absolute inset-x-0 bottom-0" :style="wallpaper"></div>
        </div>
        <nav
            v-if="groups.length > 0"
            class="dock absolute inset-x-0 bottom-0 flex items-center justify-center"
            :class="isUp ? `` : `is-down`"
            :style="{ height: `${strip}px` }"
            :aria-label="t(`local.dock.label`)"
        >
            <DockGlass
                class="dock-pill relative flex items-end"
                :style="{ padding: `${PAD}px`, height: `${size + 2 * PAD}px`, translate: `${laid.shift}px 0` }"
            >
                <TransitionGroup name="dock-group">
                    <div
                        v-for="(group, groupIndex) in groups"
                        :key="group.key"
                        role="group"
                        :aria-label="group.things[0]?.label"
                        class="dock-group relative flex items-end"
                        :class="group.isGhost ? `opacity-45` : ``"
                        :style="{ gap: `${GAP}px`, marginInlineStart: groupIndex === 0 ? `0` : `${RULE}px` }"
                    >
                        <span
                            v-if="groupIndex > 0"
                            class="dock-rule absolute"
                            :style="{ left: `${-(RULE + 1) / 2}px`, height: `${size * 0.74}px`, bottom: `${size * 0.13}px` }"
                        ></span>
                        <button
                            v-for="(thing, index) in group.things"
                            :key="thing.key"
                            type="button"
                            class="dock-thing relative block cursor-pointer outline-none"
                            :style="pressable"
                            :aria-label="thing.label"
                            :title="isPlain ? thing.label : undefined"
                            @click="press(thing.press)"
                            @pointerdown="lift($event, group, thing)"
                            @contextmenu.prevent="openMenu($event, group.shown)"
                        >
                            <DockTile
                                :thing="thing"
                                :size="sizeOf(groupIndex, index)"
                                :open="thing.open"
                                :front="thing.kind === `logo` && group.shown?.front === true"
                            />
                            <span v-if="!isPlain && isPointed(groupIndex, index)" class="dock-name ui-tooltip-body absolute">{{ thing.label }}</span>
                        </button>
                    </div>
                </TransitionGroup>
            </DockGlass>
        </nav>
        <div
            v-if="lifted"
            class="pointer-events-none fixed z-10"
            :style="{ left: `${lifted.left}px`, top: `${Math.max(lifted.top, NAME_PX)}px`, padding: pressable.padding }"
        >
            <DockTile :thing="lifted.thing" :size="size" />
            <span v-if="lifted.isOut" class="dock-name ui-tooltip-body absolute">{{ t(`ui.action.remove`) }}</span>
        </div>
        <ContextMenu ref="contextMenu" :model="menuItems" @hide="closeMenu" />
    </main>
</template>

<style scoped>
/* The picture is the screen's, and its lowest part is drawn here: this page is no screen to fix it to. */
.dock-strip > .os-desktop {
    background-attachment: scroll;
}

.dock-strip {
    transition: opacity 200ms ease-out;
}

.dock {
    transition: translate 320ms cubic-bezier(0.2, 0.9, 0.25, 1);
}

.dock.is-down {
    translate: 0 100%;
}

/* All that a move of the pointer changes, over the same time, so what is under it stays there on the way too. */
.dock-pill {
    transition: translate 90ms ease-out;
}

.dock-thing :deep(.dock-tile) {
    transition:
        width 90ms ease-out,
        height 90ms ease-out;
}

.dock-thing:focus-visible :deep(.dock-tile-plate) {
    outline: 2px solid var(--color-primary-500);
}

.dock-thing:active :deep(.dock-tile-plate) {
    filter: brightness(0.82);
}

.dock-rule {
    width: 1px;
    background: var(--color-content);
    opacity: 0.2;
}

/* What is behind it is another window's, which nothing here can blur. */
.dock-name {
    background: color-mix(in oklab, var(--ui-tooltip-fill) 94%, transparent);
    bottom: calc(100% + 1px);
    left: 50%;
    translate: -50% 0;
    display: block;
    width: max-content;
    max-width: 16rem;
    text-overflow: ellipsis;
    white-space: nowrap;
    pointer-events: none;
}

.dock-group-move,
.dock-group-enter-active,
.dock-group-leave-active {
    transition:
        transform 220ms cubic-bezier(0.2, 0.9, 0.25, 1),
        opacity 160ms ease-out;
}

.dock-group-enter-from,
.dock-group-leave-to {
    opacity: 0;
    transform: translateY(14px) scale(0.8);
}

.dock-group-leave-active {
    position: absolute;
}
</style>
