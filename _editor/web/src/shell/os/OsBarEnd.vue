<!-- THE SYSTEM'S END OF THE BAR of Intentic OS's screen (local/browser/strip/systemEnd.ts): the signs of the system
     (OsSigns.vue), and its clock with what waits in every sandbox (OsInbox.vue). -->
<script setup lang="ts">
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { type Component, computed } from "vue";
import type { LocalBrowserRoster } from "../../app/environments/localHost";
import OsInbox, { type InboxPlace } from "./OsInbox.vue";
import OsSigns from "./OsSigns.vue";
import { useMinuteClock } from "./osStatus";

const { roster, panel } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** What opens under one of the signs. */
    panel: Component | undefined;
}>();
const emit = defineEmits<{ go: [path: string] }>();

const now = useMinuteClock();
const toAgents = (id: string): void => emit(`go`, insidePath(id, page.agents()));
const places = computed<readonly InboxPlace[]>(() =>
    (roster?.sandboxes ?? []).map((box) => ({
        id: box.id,
        name: box.name,
        image: box.image ?? null,
        waiting: box.needsYou ?? 0,
        working: box.working ?? 0,
    })),
);
</script>

<template>
    <OsSigns :panel="panel" />
    <OsInbox :places="places" :now="now" @press="toAgents" />
</template>
