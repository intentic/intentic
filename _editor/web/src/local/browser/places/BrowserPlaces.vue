<!-- THE PERSON'S SANDBOXES, at the left end of the strip in Intentic Browser's own window (docs/architecture/browser.md): the
     places of Intentic OS's bar (shell/os/OsBar.vue), drawn by the same tile, in the same order and as many as fit, the rest
     behind one press. A press shows that sandbox where a web page goes, on the view the one before it was on; on the one in
     front, its settings. Alt+1–9 count them, here and inside a sandbox alike. The app keeps the list and how each stands
     (its browser/editor.rs), as a sandbox's page last told it. -->
<script setup lang="ts">
import { type TooltipValue, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import type { LocalBrowserHost, LocalBrowserListed, LocalBrowserRoster } from "../../../app/environments/localHost";
import { presenceWords } from "../../../features/sandbox/gates/switcherRows";
import { ADD_SANDBOX_PATH } from "../../../models/sandbox/addSandbox";
import OsMorePlaces, { type MorePlace } from "../../../shell/os/OsMorePlaces.vue";
import OsPlaceTile from "../../../shell/os/OsPlaceTile.vue";
import { placesFit, usePlacesRoom } from "../../../shell/os/osPlaces";
import { sandboxPressed } from "../localTabs";
import { sandboxPath, sandboxSettingsPath } from "./sandboxPaths";

const { host, current } = defineProps<{
    host: LocalBrowserHost;
    /** The sandbox in front; none while a tab is. */
    current: string | undefined;
}>();
const emit = defineEmits<{ go: [path: string] }>();

const t = useT();
const roster = shallowRef<LocalBrowserRoster>();
const boxes = computed<readonly LocalBrowserListed[]>(() => roster.value?.sandboxes ?? []);

// The strip's share of the window, measured in its own tiles, of which the + always stands there.
const ruler = ref<HTMLElement | null>(null);
const add = ref<HTMLElement | null>(null);
const room = usePlacesRoom(ruler, add, 1);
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

const said = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined).join(` · `);
const standing = ({ id, presence, needsYou = 0, working }: LocalBrowserListed): string =>
    said([
        presenceWords(presence, { working }),
        needsYou > 0 && id !== current ? t(`home.otherSandboxes.needing`, { count: needsYou }, needsYou) : undefined,
    ]);
const tipOf = (box: LocalBrowserListed, index: number): TooltipValue => {
    const note = said([
        box.id === current ? t(`shared.settings`) : undefined,
        standing(box) || undefined,
        index < 9 ? t(`local.browser.sandboxShortcut`, { number: index + 1 }) : undefined,
    ]);
    return note === `` ? box.name : { title: box.name, note };
};
const labelOf = (box: LocalBrowserListed): string =>
    said([box.id === current ? t(`sandbox.sandboxSwitcher.settingsOf`, { name: box.name }) : box.name, standing(box) || undefined]);

const press = (id: string): void => emit(`go`, id === current ? sandboxSettingsPath(id) : sandboxPath(id));
const addLabel = computed(() => (roster.value?.signedIn === false ? t(`local.placeSwitcher.putAgentsToWork`) : t(`sandbox.words.addSandbox`)));

const onKey = (event: KeyboardEvent): void => {
    const at = sandboxPressed(event);
    const box = at === undefined ? undefined : boxes.value[at];
    if (box !== undefined) {
        event.preventDefault();
        event.stopPropagation();
        emit(`go`, sandboxPath(box.id));
    }
};

let stop: (() => void) | undefined;
onMounted(async () => {
    window.addEventListener(`keydown`, onKey, true);
    stop = host.onRoster((now) => (roster.value = now));
    roster.value = await host.roster();
});
onBeforeUnmount(() => {
    window.removeEventListener(`keydown`, onKey, true);
    stop?.();
});
</script>

<template>
    <span ref="ruler" class="pointer-events-none absolute start-0 h-0 w-2/5" aria-hidden="true"></span>
    <nav v-if="roster" class="browser-places flex shrink-0 items-center gap-0.5 self-stretch ps-2" :aria-label="t(`shared.sandboxes`)">
        <OsPlaceTile
            v-for="{ box, index } in shown"
            :key="box.id"
            :name="box.name"
            :image="box.image ?? null"
            :presence="box.presence"
            :badge="(box.needsYou ?? 0) > 0 ? { count: box.needsYou ?? 0 } : undefined"
            :current="box.id === current"
            :aria-label="labelOf(box)"
            v-tooltip.bottom="tipOf(box, index)"
            @click="press(box.id)"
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
