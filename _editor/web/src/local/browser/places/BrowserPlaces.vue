<!-- THE PERSON'S SANDBOXES, at the left end of the strip in Intentic Browser's own window: the
     places of Intentic OS's bar (shell/os/OsBar.vue), drawn by the same tile, in the same order and as many as fit, the rest
     behind one press. They are the strip's pinned tabs: the one in front is lifted out of it as a tab in front is, by the
     same shape, so the strip always has one thing risen from it and that is what the page is. A press shows that sandbox
     where a web page goes, on the view the one before it was on; on the one in front, its settings. Alt+1–9 count them, here
     and inside a sandbox alike. One dragged off the strip, or sent there from its menu, is in a window of its own: its tile
     stays, ringed, and a press brings that window forward. On the bar of Intentic OS's screen This computer stands before
     them, a place as they are.
     The app keeps the list and how each stands (its browser/editor.rs), as a sandbox's page last told it. -->
<script setup lang="ts">
import { ContextMenu, type TooltipValue, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { LocalBrowserListed, LocalBrowserRoster, LocalBrowserThing } from "../../../app/environments/localHost";
import { type StripCarrier, useStripCarry } from "../../../features/browsers/strip/stripCarry";
import StripLift from "../../../features/browsers/strip/StripLift.vue";
import { presenceWords } from "../../../features/sandbox/gates/switcherRows";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import OsMorePlaces, { type MorePlace } from "../../../shell/os/OsMorePlaces.vue";
import OsPlaceTile from "../../../shell/os/OsPlaceTile.vue";
import { placesFit, usePlacesRoom } from "../../../shell/os/osPlaces";
import { openThisComputerSpace } from "../../../shell/os/osShell";
import { sandboxPressed } from "../localTabs";
import { sandboxPath, sandboxSettingsPath } from "./sandboxPaths";

const { roster, current, computer, away, docking, carrier } = defineProps<{
    roster: LocalBrowserRoster;
    /** The sandbox in front; none while a tab is, or This computer. */
    current: string | undefined;
    /** This computer, where it is a place of the screen's. */
    computer?: `front` | `listed`;
    /** Those in windows of their own. */
    away: readonly { readonly sandbox: string; readonly front: boolean }[];
    /** One whose window is held over the strip, about to be back. */
    docking: string | undefined;
    /** What takes one dragged off the strip, by its id. */
    carrier: StripCarrier;
}>();
const emit = defineEmits<{
    go: [path: string];
    takeOut: [thing: LocalBrowserThing];
    putBack: [thing: LocalBrowserThing];
}>();

const t = useT();
const boxes = computed<readonly LocalBrowserListed[]>(() => roster.sandboxes);

// The strip's share of the window, measured in its own tiles, of which the + always stands there.
const ruler = ref<HTMLElement | null>(null);
const add = ref<HTMLElement | null>(null);
const room = usePlacesRoom(ruler, add, computer === undefined ? 1 : 2);
const fit = computed(() => {
    const calls = boxes.value.map(({ id, needsYou = 0, working = 0 }) => ({ id, waiting: needsYou, working }));
    return placesFit(calls, room.value.all, room.value.withMore, current);
});
// Each with its place in the whole list, which Alt+1–9 count whatever is hidden.
const shown = computed(() => {
    const kept = new Set(fit.value.shown);
    return boxes.value.flatMap((box, index) => (kept.has(box.id) ? [{ box, index }] : []));
});
const places = computed<readonly MorePlace[]>(() => {
    const hidden = new Set(fit.value.hidden);
    return boxes.value.map((box) => ({
        id: box.id,
        name: box.name,
        image: box.image ?? null,
        presence: box.presence,
        waiting: box.needsYou ?? 0,
        hidden: hidden.has(box.id),
    }));
});

/* THE ONE IN FRONT, LIFTED: where its tile stands, read off the tile itself as the tabs' own is (LiveTabStrip.vue). */
const nav = ref<HTMLElement | null>(null);
const tileOf = (id: string): HTMLElement | null | undefined => nav.value?.querySelector<HTMLElement>(`[data-place="${CSS.escape(id)}"]`);
const THIS_COMPUTER = `this-computer`;
const raised = computed(() => (computer === `front` ? THIS_COMPUTER : current));
const LIFT_PAD_PX = 3;
const lift = ref<{ readonly left: number; readonly width: number }>();
const gliding = ref(false);
const measure = (): void => {
    const tile = raised.value === undefined ? undefined : tileOf(raised.value);
    lift.value = tile === undefined || tile === null ? undefined : { left: tile.offsetLeft - LIFT_PAD_PX, width: tile.offsetWidth + 2 * LIFT_PAD_PX };
};
watch(
    [raised, shown],
    async () => {
        // From nothing it comes where it is; from another place it slides.
        gliding.value = lift.value !== undefined;
        await nextTick();
        measure();
    },
    { immediate: true },
);

/* OUT OF THE STRIP, by hand or from its menu. */
const outOf = (id: string): `apart` | `front` | undefined => {
    const own = id === docking ? undefined : away.find((one) => one.sandbox === id);
    return carry.lifted.value === id ? `apart` : own === undefined ? undefined : own.front ? `front` : `apart`;
};
const carry = useStripCarry({
    strip: () => nav.value,
    bar: () => nav.value?.closest<HTMLElement>(`[data-window-bar]`),
    elementOf: tileOf,
    // In the reader's own order, which is arranged where they are listed whole.
    runOf: (id) => [id],
    leaves: (id) => !away.some((one) => one.sandbox === id),
    carrier: () => carrier,
    moved: () => undefined,
});
const menu = ref<{ show: (event: Event) => void }>();
const menuItems = ref<MenuItem[]>([]);
const openMenu = (event: Event, { id }: LocalBrowserListed): void => {
    event.preventDefault();
    menuItems.value = [
        outOf(id) === undefined
            ? { label: t(`browsers.tabWindow.takeOut`), icon: `picture-in-picture`, command: () => emit(`takeOut`, { sandbox: id }) }
            : { label: t(`browsers.tabWindow.putBack`), icon: `picture-in-picture`, command: () => emit(`putBack`, { sandbox: id }) },
        { label: t(`shared.settings`), icon: `sliders-h`, command: () => emit(`go`, sandboxSettingsPath(id)) },
    ];
    menu.value?.show(event);
};

const said = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined).join(` · `);
const standing = ({ id, presence, needsYou = 0, working }: LocalBrowserListed): string =>
    said([
        presenceWords(presence, { working }),
        needsYou > 0 && id !== current ? t(`home.otherSandboxes.needing`, { count: needsYou }, needsYou) : undefined,
    ]);
const tipOf = (box: LocalBrowserListed, index: number): TooltipValue => {
    const note = said([
        outOf(box.id) !== undefined ? t(`browsers.tabWindow.ownWindow`) : box.id === current ? t(`shared.settings`) : undefined,
        standing(box) || undefined,
        index < 9 ? t(`local.browser.sandboxShortcut`, { number: index + 1 }) : undefined,
    ]);
    return note === `` ? box.name : { title: box.name, note };
};
const labelOf = (box: LocalBrowserListed): string =>
    said([
        box.id === current ? t(`sandbox.sandboxSwitcher.settingsOf`, { name: box.name }) : box.name,
        outOf(box.id) === undefined ? undefined : t(`browsers.tabWindow.ownWindow`),
        standing(box) || undefined,
    ]);

const press = (id: string): void => emit(`go`, id === current ? sandboxSettingsPath(id) : sandboxPath(id));
const addLabel = computed(() => (!roster.signedIn ? t(`local.placeSwitcher.putAgentsToWork`) : t(`sandbox.words.addSandbox`)));

const onKey = (event: KeyboardEvent): void => {
    const at = sandboxPressed(event);
    const box = at === undefined ? undefined : boxes.value[at];
    if (box !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        emit(`go`, sandboxPath(box.id));
    }
};

onMounted(() => window.addEventListener(`keydown`, onKey, true));
onBeforeUnmount(() => window.removeEventListener(`keydown`, onKey, true));
</script>

<template>
    <span ref="ruler" class="pointer-events-none absolute start-0 h-0 w-2/5" aria-hidden="true"></span>
    <!-- A logo is a picture, which the engine would drag as one. -->
    <nav
        ref="nav"
        class="browser-places relative flex shrink-0 items-center gap-0.5 self-stretch pb-1 ps-2"
        :aria-label="t(`shared.sandboxes`)"
        @dragstart.prevent
    >
        <StripLift v-if="lift" :left="lift.left" :width="lift.width" :glide="gliding" />
        <button
            v-if="computer"
            type="button"
            :data-place="THIS_COMPUTER"
            :aria-current="computer === `front` ? `page` : undefined"
            :class="ui.iconButton({ size: `md`, round: true }, `browser-places-add shrink-0`)"
            :aria-label="t(`sandbox.sandboxSwitcher.thisComputer`)"
            v-tooltip.bottom="{ title: t(`sandbox.sandboxSwitcher.thisComputer`), note: t(`shell.os.shortcut`, { number: 0 }) }"
            @click="openThisComputerSpace()"
        >
            <Icon name="desktop" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <OsPlaceTile
            v-for="{ box, index } in shown"
            :key="box.id"
            :name="box.name"
            :image="box.image ?? null"
            :presence="box.presence"
            :badge="(box.needsYou ?? 0) > 0 ? { count: box.needsYou ?? 0 } : undefined"
            :current="box.id === current || box.id === docking"
            :out="outOf(box.id)"
            :data-place="box.id"
            :aria-label="labelOf(box)"
            v-tooltip.bottom="carry.lifted.value === undefined && tipOf(box, index)"
            @pointerdown="carry.press($event, box.id)"
            @click="press(box.id)"
            @contextmenu="openMenu($event, box)"
            @keydown.shift.f10="openMenu($event, box)"
        />
        <OsMorePlaces :places="places" :current="current" @press="press" />
        <button
            ref="add"
            type="button"
            :class="ui.iconButton({ size: `md`, round: true }, `browser-places-add shrink-0`)"
            :aria-label="addLabel"
            v-tooltip.bottom="addLabel"
            @click="emit(`go`, ADD_SANDBOX_PATH)"
        >
            <Icon name="box-plus" class="icon-rail-glyph" aria-hidden="true" />
        </button>
        <span class="ms-1 h-5 w-px bg-line-strong" aria-hidden="true"></span>
        <ContextMenu ref="menu" :model="menuItems" :min-width="14" />
    </nav>
</template>

<style scoped>
/* The measures of Intentic OS's bar (shell/os/OsBar.vue), whose places these are, on the strip's ground. */
.browser-places {
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-picture-size: calc(1.125rem / var(--ui-text-scale));
    --icon-rail-glyph-size: calc(0.875rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
    --ui-tile-ground: var(--color-canvas);
}

.browser-places-add {
    width: var(--icon-rail-tile-size);
    height: var(--icon-rail-tile-size);
}
</style>
