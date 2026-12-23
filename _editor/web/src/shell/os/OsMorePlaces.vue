<!-- THE BAR'S OVERFLOW (osPlaces.ts): the sandboxes that do not fit on the bar's left end, behind one press at the end of
     those that do, drawn as how many there are and a chevron, so it reads apart from the + beside it. Its count is what
     waits in them, in the corner every tile carries it; seldom there, since a sandbox that waits comes forward onto the
     bar while there is room. A press opens every sandbox at once, as a launcher does: each its mark over its name, with
     what waits and whether it is awake where its tile on the bar has them, and a field to find one by name, Enter going
     into the first found. One of the bar's panels (osBarPanels.ts). -->
<script setup lang="ts">
import { AnchoredOverlay, SandboxLogo, SearchBar, ui } from "@intentic/ui";
import Icon from "@intentic/ui/icon";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, ref, watch } from "vue";
import { fadedPresence, type SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import SandboxPresenceDot from "../../components/rail/SandboxPresenceDot.vue";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";
import { joinOsBar } from "./osBarPanels";

export interface MorePlace {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    readonly presence?: SandboxPresence | undefined;
    readonly waiting: number;
    /** Not on the bar now: counted on the press. */
    readonly hidden: boolean;
}

const { places, current } = defineProps<{
    places: readonly MorePlace[];
    current: string | undefined;
}>();
const emit = defineEmits<{ press: [id: string] }>();

const t = useT();
const hiddenCount = computed(() => places.filter((place) => place.hidden).length);
const hiddenWaiting = computed(() => places.reduce((sum, place) => sum + (place.hidden ? place.waiting : 0), 0));
const label = computed(() => t(`shell.os.more.label`, { count: hiddenCount.value }, hiddenCount.value));

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const query = ref(``);
// Typing finds one at once, however it was opened: the field has the keyboard as the panel comes up.
watch(open, async (now) => {
    if (!now) {
        query.value = ``;
        return;
    }
    await nextTick();
    panel.value?.querySelector<HTMLInputElement>(`input`)?.focus();
});
const arrive = joinOsBar(`places`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => (open.value = false),
    surface: () => panel.value,
});

const found = computed(() => {
    const words = query.value.trim().toLowerCase();
    return words === `` ? places : places.filter((place) => place.name.toLowerCase().includes(words));
});
const go = (id: string): void => {
    open.value = false;
    emit(`press`, id);
};
const goFirst = (): void => {
    const [first] = found.value;
    if (first !== undefined) {
        go(first.id);
    }
};
</script>

<template>
    <button
        v-if="hiddenCount > 0"
        ref="trigger"
        type="button"
        :class="
            ui.textButton(
                { tone: `quiet`, flush: true },
                `relative h-(--icon-rail-tile-size) shrink-0 rounded-md ps-1.5 pe-1 tabular-nums hover:bg-overlay`,
                open && `bg-overlay`,
            )
        "
        :aria-label="label"
        :aria-expanded="open"
        aria-haspopup="dialog"
        v-tooltip.bottom="!open && label"
        data-os-more
        @pointerenter="arrive"
        @click="open = !open"
    >
        <span aria-hidden="true">{{ hiddenCount }}</span>
        <Icon name="chevron-down" class="text-2xs" aria-hidden="true" />
        <ViewBadgeChip
            :badge="hiddenWaiting > 0 ? { count: hiddenWaiting } : undefined"
            class="icon-rail-mark os-more-mark pointer-events-none absolute"
            aria-hidden="true"
        />
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="start" restore-focus>
        <div ref="panel" class="flex w-[23rem] flex-col gap-2 p-2" role="dialog" :aria-label="t(`shared.sandboxes`)">
            <SearchBar
                v-model="query"
                dense
                variant="field"
                :placeholder="t(`shell.os.more.find`)"
                :aria-label="t(`shell.os.more.find`)"
                @keydown.enter.prevent="goFirst"
            />
            <div v-if="found.length > 0" class="grid grid-cols-4 gap-1">
                <button
                    v-for="place in found"
                    :key="place.id"
                    type="button"
                    class="group relative flex min-w-0 flex-col items-center gap-1 rounded-md px-1 pb-1.5 pt-2 transition-colors"
                    :class="place.id === current ? `ui-row-select-on ui-row-select-plate` : `hover:bg-overlay`"
                    :aria-current="place.id === current ? `true` : undefined"
                    :aria-label="
                        place.waiting > 0 ? t(`shell.os.more.placeWaiting`, { name: place.name, count: place.waiting }, place.waiting) : place.name
                    "
                    @click="go(place.id)"
                >
                    <span class="relative flex size-8 items-center justify-center">
                        <span
                            class="flex size-8 items-center justify-center overflow-hidden rounded-md"
                            :class="fadedPresence(place.presence) && `opacity-40 grayscale`"
                        >
                            <SandboxLogo :image="place.image" :name="place.name" :size="28" />
                        </span>
                        <ViewBadgeChip
                            :badge="place.waiting > 0 ? { count: place.waiting } : undefined"
                            class="pointer-events-none absolute -right-1.5 -top-1.5 text-2xs"
                            aria-hidden="true"
                        />
                        <SandboxPresenceDot :presence="place.presence" class="os-more-presence" />
                    </span>
                    <span
                        class="w-full truncate text-center text-xs"
                        :class="place.id === current ? `text-content` : `text-muted group-hover:text-content`"
                    >
                        {{ place.name }}
                    </span>
                </button>
            </div>
            <p v-else class="px-2 py-3 text-center text-xs text-muted">{{ t(`shell.os.more.none`) }}</p>
        </div>
    </AnchoredOverlay>
</template>

<style scoped>
/* The count in the press's upper right corner, as a sandbox tile's (OsPlaceTile.vue `.os-place-mark`). */
.os-more-mark {
    top: 1px;
    right: -2px;
    height: 1.4em;
    min-width: 1.4em;
    padding-inline: 0.2em;
    --tw-ring-shadow: 0 0 0 1px var(--ui-tile-ground);
}

/* Its presence dot on the mark's lower right corner, a size up from the bar's, as the mark is. */
.os-more-presence {
    right: -2px;
    bottom: -2px;
    --icon-rail-presence-size: 0.5rem;
}
</style>
