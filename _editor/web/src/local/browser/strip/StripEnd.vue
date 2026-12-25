<!-- THE STRIP'S RIGHT END: this computer and its reader, where every desktop keeps them, and the one place on the strip that
     never moves for a tab. On Intentic OS, whose screen this browser is, first the signs of the system's own bar (OsSigns.vue)
     and its clock with what waits in every sandbox (OsInbox.vue); anywhere else the system's own bar says those. Then whose
     browser it is (BrowserYou.vue). What stands before them is the caller's: the agents, while a sandbox has the page. -->
<script setup lang="ts">
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { computed, useTemplateRef } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import OsInbox, { type InboxPlace } from "../../../shell/os/OsInbox.vue";
import { osShell, useMinuteClock } from "../../../shell/os/osShell";
import OsSigns from "../../../shell/os/OsSigns.vue";
import BrowserYou from "./BrowserYou.vue";

const { roster, window: isWindow } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** The browser's own window; anywhere else what stands around it says all but what the caller puts here. */
    window?: boolean;
}>();
const emit = defineEmits<{ go: [path: string]; passwords: [] }>();

const isSystem = isWindow && osShell();
const now = useMinuteClock();
const end = useTemplateRef<HTMLElement>(`end`);
const footOf = (): number | undefined => end.value?.getBoundingClientRect().bottom;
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
    <div ref="end" class="strip-end flex shrink-0 items-center gap-1 self-stretch px-1.5 pb-1">
        <slot />
        <template v-if="isSystem">
            <OsSigns :foot="footOf" />
            <OsInbox :places="places" :now="now" @press="toAgents" />
        </template>
        <BrowserYou v-if="roster" :roster="roster" @go="(path) => emit(`go`, path)" @passwords="emit(`passwords`)" />
    </div>
</template>

<style scoped>
/* The measures of Intentic OS's bar (shell/os/OsBar.vue), whose signs and clock these are. */
.strip-end {
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}
</style>
