<!-- A SANDBOX'S PRESENCE on its logo's tile (client/sandbox/wake/sandboxPresence.ts): green while it is awake, the same
     green pulsing while its agents work, grey while it starts, red while it does not answer, and nothing while it
     sleeps, the ordinary state of a quiet sandbox. Never dimmed with the logo. The call site puts it in the
     tile's lower right corner; the count of what waits for the reader keeps the upper right. aria-hidden: the tile's own
     label says it (switcherRows.ts `presenceNote`). -->
<script setup lang="ts">
import { computed } from "vue";
import type { SandboxPresence } from "../../client/sandbox/wake/sandboxPresence";
import { RAIL_DOT, type RailDot } from "./railDot";

const { presence } = defineProps<{ presence: SandboxPresence | undefined }>();

const dotOf = (shown: SandboxPresence | undefined): RailDot | undefined => {
    switch (shown) {
        case `awake`:
            return `success`;
        case `working`:
            return `active`;
        case `starting`:
            return `live`;
        case `fault`:
            return `fault`;
        default:
            return undefined;
    }
};
const dot = computed(() => dotOf(presence));
</script>

<template>
    <span v-if="dot !== undefined" class="icon-rail-presence rounded-full" :class="RAIL_DOT[dot]" :data-presence="presence" aria-hidden="true"></span>
</template>
