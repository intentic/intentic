<!-- THE STRIP'S RIGHT END: this computer and its reader, where every desktop keeps them, and the one place on the strip that
     never moves for a tab. Where the strip is the bar of a whole screen, first the system's own signs (systemEnd.ts);
     anywhere else the system's own bar says those. Then whose browser it is (BrowserYou.vue). What stands before them is the
     caller's: the agents, while a sandbox has the page. -->
<script setup lang="ts">
import type { Component } from "vue";
import type { LocalBrowserRoster } from "../../../app/environments/localHost";
import BrowserYou from "./BrowserYou.vue";

const { roster, system, computer, panel } = defineProps<{
    roster: LocalBrowserRoster | undefined;
    /** The system's end, while the strip is the bar of a screen. */
    system: Component | undefined;
    /** This computer is what the screen shows. */
    computer: boolean;
    /** What opens under one of the system's signs. */
    panel: Component | undefined;
}>();
const emit = defineEmits<{ go: [path: string]; passwords: []; leaveComputer: [] }>();
const go = (path: string): void => emit(`go`, path);
</script>

<template>
    <div class="strip-end flex shrink-0 items-center gap-1 self-stretch px-1.5 pb-1">
        <slot />
        <component :is="system" v-if="system" :roster="roster" :computer="computer" :panel="panel" @go="go" @leave-computer="emit(`leaveComputer`)" />
        <BrowserYou v-if="roster" :roster="roster" @go="go" @passwords="emit(`passwords`)" />
    </div>
</template>

<style scoped>
.strip-end {
    --icon-rail-tile-size: calc(1.625rem / var(--ui-text-scale));
    --icon-rail-mark-size: calc(0.4375rem / var(--ui-text-scale));
}
</style>
