<!-- One line of the dock over the composer: drawn while it is the one that stands (dockSeats.ts), with every other line an icon at its end. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import { computed } from "vue";
import ChatDockFold from "./ChatDockFold.vue";
import ChatDockInstead from "./ChatDockInstead.vue";
import ChatDockRow from "./ChatDockRow.vue";
import ChatDockSeats from "./ChatDockSeats.vue";
import { type DockSeat, type DockTone, type DockWords, useDock } from "./dockSeats";

// THE LINE JOINS THE MESSAGE BOX, which is its field: with `words`, an empty box invites an answer to it and what is typed
// there goes to it (dockAnswer.ts), so no line carries a field or a pencil of its own. While words are being typed to it
// the presses give way to the one other thing those words could be, a message.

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
    prose?: boolean;
    opens?: string | undefined;
    count?: number | undefined;
    words?: DockWords | undefined;
}>();
const emit = defineEmits<{ open: [] }>();

const dock = useDock();
dock?.stand(() => ({
    seat: props.seat,
    about: typeof props.about === `string` ? [props.about] : props.about,
    icon: props.icon,
    tone: props.tone,
    spin: props.spin,
    label: props.kind === undefined ? props.title : `${props.kind} · ${props.title}`,
    count: props.count,
    words: props.words,
}));

const drawn = computed(() => dock === undefined || dock.shown.value?.seat === props.seat);
const several = computed(() => dock?.several.value === true);
const typing = computed(() => dock?.typing.value === props.seat);
const FORWARDED = [`mark`, `meta`, `detail`, `default`] as const;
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
        :opens="opens"
        :bare="several"
        :data-dock-line="seat"
        @open="emit(`open`)"
    >
        <template v-for="name in FORWARDED.filter((slot) => $slots[slot])" :key="name" #[name]><slot :name="name" /></template>
        <template v-if="typing || $slots[`actions`]" #actions>
            <ChatDockInstead v-if="typing" />
            <slot v-else name="actions" />
        </template>
        <template v-if="several" #icons><ChatDockSeats /></template>
        <template v-if="$slots[`tail`]" #tail><slot name="tail" /></template>
        <template v-if="dock !== undefined" #end><ChatDockFold /></template>
    </ChatDockRow>
</template>
