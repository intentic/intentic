<!-- THE CLOCK, AND WHAT WAITS FOR ITS READER IN EVERY SANDBOX (2026-12-16, the owner agreeing to the audit of the bar): the
     day and the time in the middle of the bar, where an eye goes without deciding to, and beside the time how much waits on
     the reader across all their sandboxes, the open one too. A press opens the inbox under it, as a desktop's clock opens
     its notifications: the day said whole, then each sandbox something waits in, most first, and after them the ones whose
     agents work, quieter. A press on one goes to its agents, where its Attention lane is. Until then the clock was said and
     not pressed ("nothing on this screen is a calendar"), and what waited in a sandbox was only a count on its tile, out of
     sight once the tile went into the bar's overflow. One of the bar's panels (local/browser/strip/barPanels.ts). -->
<script setup lang="ts">
import { AnchoredOverlay, SandboxLogo, ui } from "@intentic/ui";
import { formatClock, formatDayLong, formatWeekdayDayMonth } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { joinBar } from "../../local/browser/strip/barPanels";
import ViewBadgeChip from "../../workbench/views/ViewBadgeChip.vue";

export interface InboxPlace {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    readonly waiting: number;
    readonly working: number;
}

const { places, now } = defineProps<{
    places: readonly InboxPlace[];
    /** The minute the clock shows. */
    now: number;
}>();
const emit = defineEmits<{ press: [id: string] }>();

const t = useT();
const day = computed(() => formatWeekdayDayMonth(now));
const time = computed(() => formatClock(now));
const dayLong = computed(() => formatDayLong(now));
const dateTime = computed(() => new Date(now).toISOString());

const waiting = computed(() => places.filter((place) => place.waiting > 0).toSorted((a, b) => b.waiting - a.waiting));
const working = computed(() => places.filter((place) => place.waiting === 0 && place.working > 0));
const total = computed(() => waiting.value.reduce((sum, place) => sum + place.waiting, 0));
const label = computed(() =>
    total.value > 0
        ? t(`shell.os.inbox.labelWaiting`, { day: dayLong.value, time: time.value, count: total.value }, total.value)
        : t(`shell.os.inbox.label`, { day: dayLong.value, time: time.value }),
);

const trigger = ref<HTMLButtonElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const open = ref(false);
const arrive = joinBar(`inbox`, {
    up: () => open.value,
    pressed: () => open.value,
    show: () => (open.value = true),
    hide: () => (open.value = false),
    surface: () => panel.value,
});
const go = (id: string): void => {
    open.value = false;
    emit(`press`, id);
};
</script>

<template>
    <button
        ref="trigger"
        type="button"
        :class="
            ui.textButton(
                { tone: `quiet`, flush: true },
                `h-(--icon-rail-tile-size) whitespace-nowrap rounded-md px-2 hover:bg-overlay`,
                open && `bg-overlay`,
            )
        "
        :aria-label="label"
        :aria-expanded="open"
        aria-haspopup="dialog"
        data-os-inbox
        @pointerenter="arrive"
        @click="open = !open"
    >
        <time class="flex items-baseline gap-2" :datetime="dateTime" aria-hidden="true">
            <!-- allow(tailwind): the bar's chrome does not grow with the text size, so its folds are pixels, not rems. -->
            <span class="@max-[860px]:hidden">{{ day }}</span>
            <span class="font-medium tabular-nums text-content">{{ time }}</span>
        </time>
        <ViewBadgeChip :badge="total > 0 ? { count: total } : undefined" class="icon-rail-mark" aria-hidden="true" />
    </button>
    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="center" restore-focus>
        <div ref="panel" class="flex w-72 flex-col p-1" role="dialog" :aria-label="label">
            <p class="px-2 pb-1.5 pt-1 text-sm font-medium text-content">{{ dayLong }}</p>
            <button
                v-for="place in waiting"
                :key="place.id"
                type="button"
                class="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-overlay"
                @click="go(place.id)"
            >
                <span class="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded">
                    <SandboxLogo :image="place.image" :name="place.name" :size="20" />
                </span>
                <span class="min-w-0 flex-1 truncate text-sm text-content">{{ place.name }}</span>
                <span class="shrink-0 text-xs text-muted">{{ t(`shell.os.inbox.waiting`, { count: place.waiting }, place.waiting) }}</span>
            </button>
            <button
                v-for="place in working"
                :key="place.id"
                type="button"
                class="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-overlay"
                @click="go(place.id)"
            >
                <span class="flex size-5 shrink-0 items-center justify-center overflow-hidden rounded opacity-70">
                    <SandboxLogo :image="place.image" :name="place.name" :size="20" />
                </span>
                <span class="min-w-0 flex-1 truncate text-sm text-muted">{{ place.name }}</span>
                <span class="shrink-0 text-xs text-muted">{{ t(`shell.os.inbox.working`, { count: place.working }, place.working) }}</span>
            </button>
            <p v-if="waiting.length === 0 && working.length === 0" class="px-2 pb-2 pt-0.5 text-xs text-muted">{{ t(`shell.os.inbox.none`) }}</p>
        </div>
    </AnchoredOverlay>
</template>
