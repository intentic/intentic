<!-- THE SYSTEM'S END OF THE BAR of Intentic OS's screen (local/browser/strip/systemEnd.ts): This computer (ThisComputer.vue)
     with the signs of the system (OsSigns.vue), and its clock with what waits in every sandbox (OsInbox.vue). -->
<script setup lang="ts">
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { type Component, computed } from "vue";
import type { LocalBrowserRoster } from "../../app/environments/localHost";
import { useDockRoom } from "../../local/dock/dockRoom";
import OsInbox, { type InboxPlace } from "./OsInbox.vue";
import OsSigns from "./OsSigns.vue";
import { useMinuteClock } from "./osStatus";
import ThisComputer from "./ThisComputer.vue";

const { roster, computer, panel } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** This computer is what the screen shows, and no tab is. */
    computer: boolean;
    /** What opens under one of the signs. */
    panel: Component | undefined;
}>();
const emit = defineEmits<{ go: [path: string]; leaveComputer: [] }>();

useDockRoom(() => roster?.dock);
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
    <div class="flex items-center">
        <ThisComputer :front="computer" @leave="emit(`leaveComputer`)" />
        <OsSigns :panel="panel" />
    </div>
    <OsInbox :places="places" :now="now" @press="toAgents" />
</template>
