<!-- One line of the dock over the composer: drawn while it is the one that stands (dockSeats.ts), with every other line an icon at its end. -->
<script setup lang="ts">
import type { IconName, TooltipValue } from "@intentic/ui";
import { computed } from "vue";
import ChatDockRow from "./ChatDockRow.vue";
import ChatDockSeats from "./ChatDockSeats.vue";
import { type DockAlong, type DockSeat, type DockTone, useDock } from "./dockSeats";

// THE LINE JOINS THE MESSAGE BOX, which is its field: with `reply`, an empty box invites one and what is sent from it is the
// reply (dockAnswer.ts), so no line carries a field or a pencil of its own. Its presses stand as they are while words are
// typed, and one that sends takes them along.

defineOptions({ inheritAttrs: false });

const props = defineProps<{
    seat: DockSeat;
    /** What it is about (dockSeats.ts DockEntry). */
    about: string | readonly string[];
    icon: IconName;
    tone: DockTone;
    spin?: boolean;
    kind?: string | undefined;
    title: string;
    /** Its icon's hover while another line stands, where the title would not say what it is (a waiting message's own words). */
    label?: string | undefined;
    prose?: boolean;
    hint?: TooltipValue;
    opens?: string | undefined;
    count?: number | undefined;
    reply?: string | undefined;
    along?: DockAlong | undefined;
}>();
const emit = defineEmits<{ open: [] }>();

const dock = useDock();
dock?.stand(() => ({
    seat: props.seat,
    about: typeof props.about === `string` ? [props.about] : props.about,
    icon: props.icon,
    tone: props.tone,
    spin: props.spin,
    label: props.label ?? (props.kind === undefined ? props.title : `${props.kind} · ${props.title}`),
    count: props.count,
    reply: props.reply,
    along: props.along,
}));

const drawn = computed(() => dock === undefined || dock.shown.value?.seat === props.seat);
const several = computed(() => dock?.several.value === true);
const FORWARDED = [`mark`, `meta`, `detail`, `actions`, `tail`, `default`] as const;
</script>

<template>
    <ChatDockRow
        v-if="drawn"
        v-bind="$attrs"
        :icon="icon"
        :tone="tone"
        :spin="spin"
        :kind="kind"
        :title="title"
        :prose="prose"
        :hint="hint"
        :opens="opens"
        :bare="several"
        :data-dock-line="seat"
        @open="emit(`open`)"
    >
        <template v-for="name in FORWARDED.filter((slot) => $slots[slot])" :key="name" #[name]><slot :name="name" /></template>
        <template v-if="several" #icons><ChatDockSeats /></template>
    </ChatDockRow>
</template>
