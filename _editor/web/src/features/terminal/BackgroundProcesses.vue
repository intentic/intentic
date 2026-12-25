<script setup lang="ts">
import { AnchoredOverlay, ui } from "@intentic/ui";
import { computed, ref } from "vue";
import { useBackgroundProcesses } from "../../models/terminal/useBackgroundProcesses";
import ProcessRows from "./running/ProcessRows.vue";
import { useT } from "@intentic/ui/i18n";

// Background-processes control for managed processes, extension gateways, dockerd: status, read-only logs,
// explicit start/stop, not killable terminal tabs. Hidden until there is anything to show.

const t = useT();

const { rows, failure } = useBackgroundProcesses();
// Must open and be measured against the floating window when the terminal is popped out there, not the main
// document. `<AnchoredOverlay>` derives both from the anchor, so no pop-out target is passed.
const trigger = ref<HTMLButtonElement | null>(null);
const open = ref(false);

const runningCount = computed(() => rows.value.filter((row) => row.running).length);
// A refused start or stop is said on its row, and marked on the trigger, since the popover may be shut when it ends.
const failed = computed(() => rows.value.some((row) => failure(row) !== undefined));
</script>

<template>
    <button
        v-if="rows.length > 0"
        ref="trigger"
        type="button"
        :class="ui.iconButton(`relative`)"
        :aria-expanded="open"
        @click="open = !open"
        v-tooltip.top="t(`terminal.backgroundProcesses.backgroundProcesses`)"
        :aria-label="t(`terminal.backgroundProcesses.backgroundProcesses`)"
    >
        <Icon name="cog" class="text-xs" />
        <span v-if="failed" class="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-danger"></span>
        <span v-else-if="runningCount > 0" class="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-success"></span>
    </button>

    <AnchoredOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="end">
        <div class="flex w-80 flex-col p-1">
            <ProcessRows @opened="open = false" />
        </div>
    </AnchoredOverlay>
</template>
