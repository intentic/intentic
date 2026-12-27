<!-- THE CALL WITH THE WHOLE WINDOW: everybody in it, what they show, and what can be done. Put away, it goes on as a card. -->
<script setup lang="ts">
import { Icon, ui, useBackDismiss, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import FocusTrap from "primevue/focustrap";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { useAuth } from "../../client/auth/useAuth";
import { type CurrentCall, useCalls } from "../../models/calls/useCalls";
import { useCallHead } from "./callClock";
import CallPresses from "./CallPresses.vue";
import CallTile from "./CallTile.vue";
import { draws } from "./pictures";
import { EVERYONE, largeTile, type StageTile, stageTiles } from "./stageTiles";
import { type Box, layoutTiles, type Room } from "./tileLayout";

// Under the notices' lane and the desktop window's own buttons, over everything else: another call ringing, or word that the
// camera would not open, is read where every notice is.

const { call } = defineProps<{ call: CurrentCall }>();
const t = useT();
const vFocustrap = FocusTrap;
const { mobile } = useDevice();
const { user } = useAuth();
const { spread } = useCalls();
const { names, clock } = useCallHead(() => call);

const tiles = computed(() =>
    stageTiles(
        call.session.people.value,
        call.session.call.value?.seats ?? [],
        call.known.value,
        { name: user.value?.name ?? ``, face: call.media.face.value, muted: call.media.muted.value || call.media.unheard.value, facing: call.media.facing.value },
        t,
    ),
);

/* WHO HAS THE ROOM: a screen as it comes up, until the reader says otherwise. */
const pressed = ref<string>();
const screens = shallowRef<readonly string[]>([]);
watch(
    () => tiles.value.filter((tile) => tile.kind === `screen`).map((tile) => tile.key),
    (now, before) => {
        screens.value = [...screens.value.filter((key) => now.includes(key)), ...now.filter((key) => !screens.value.includes(key))];
        if (now.some((key) => before?.includes(key) !== true)) {
            pressed.value = undefined;
        }
    },
    { immediate: true },
);
const large = computed(() => largeTile(tiles.value, pressed.value, screens.value));
// The reader's own picture is what a phone's other camera is turned to by.
const pressable = (tile: StageTile): string | undefined => {
    if (tile.own) {
        return mobile.value ? t(`calls.flip`) : undefined;
    }
    if (tile.key === large.value) {
        return t(`calls.shrink`);
    }
    return tiles.value.filter((each) => !each.own).length < 2 ? undefined : t(`calls.enlarge`, { name: tile.look.name });
};
const press = (tile: StageTile): void => {
    if (tile.own) {
        // refused by a phone with one camera, whose picture stays.
        void call.media.turnCamera(call.media.facing.value === `environment` ? `user` : `environment`).catch(() => undefined);
    } else {
        pressed.value = tile.key === large.value ? EVERYONE : tile.key;
    }
};

/* WHERE THEY STAND. */
const area = useTemplateRef<HTMLElement>(`area`);
const room = shallowRef<Room>({ width: 0, height: 0 });
const boxes = computed(() => layoutTiles(tiles.value, room.value, large.value));
const placed = computed(() =>
    tiles.value.flatMap((tile): { tile: StageTile; box: Box }[] => {
        const box = boxes.value.get(tile.key);
        return box === undefined ? [] : [{ tile, box }];
    }),
);
// One other person is named by the head already.
const named = (tile: StageTile): boolean => !tile.own && tiles.value.filter((each) => !each.own).length > 1;
let sizes: ResizeObserver | undefined;
const root = useTemplateRef<HTMLElement>(`root`);
onMounted(() => {
    sizes = new ResizeObserver(() => (room.value = { width: area.value?.clientWidth ?? 0, height: area.value?.clientHeight ?? 0 }));
    if (area.value !== null) {
        sizes.observe(area.value);
    }
    void nextTick(() => root.value?.focus({ preventScroll: true }));
});
onBeforeUnmount(() => sizes?.disconnect());

const inviting = ref(false);
const picking = ref(false);
useBackDismiss(computed({ get: () => mobile.value, set: () => (spread.value = false) }));
const onEscape = (): void => {
    if (!inviting.value && !picking.value) {
        spread.value = false;
    }
};
</script>

<template>
    <div
        ref="root"
        v-focustrap
        class="fixed inset-0 z-40 flex flex-col bg-canvas text-content focus:outline-none"
        role="dialog"
        aria-modal="true"
        :aria-label="names"
        tabindex="-1"
        data-call-stage
        @keydown.escape.stop="onEscape"
    >
        <header class="flex h-14 shrink-0 items-center gap-3 pr-[calc(var(--window-controls-width)+0.75rem)] pl-4 max-md:pt-[env(safe-area-inset-top)] max-md:box-content">
            <div class="flex min-w-0 flex-1 items-baseline gap-3">
                <h2 class="truncate text-sm font-semibold">{{ names }}</h2>
                <p v-if="clock !== undefined" class="shrink-0 text-sm text-muted tabular-nums" role="timer" aria-live="off">{{ clock }}</p>
            </div>
            <button type="button" :class="ui.iconButton({ size: mobile ? `xl` : `lg` })" :aria-label="t(`calls.putAway`)" v-tooltip.bottom="t(`calls.putAway`)" data-call-away @click="spread = false">
                <Icon name="window-minimize" />
            </button>
        </header>
        <div class="min-h-0 flex-1 px-3 max-md:px-2">
            <div ref="area" class="relative size-full overflow-hidden">
                <CallTile
                    v-for="{ tile, box } in placed"
                    :key="tile.key"
                    :tile="tile"
                    :box="box"
                    :named="named(tile)"
                    :press="pressable(tile)"
                    @press="press(tile)"
                    @drawn="(lines) => draws(tile.link, tile.key, tile.kind === `screen` ? `screen` : `camera`, lines)"
                />
            </div>
        </div>
        <footer data-lane-floor class="shrink-0 px-3 py-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <CallPresses v-model:inviting="inviting" v-model:picking="picking" :call="call" />
        </footer>
    </div>
</template>
