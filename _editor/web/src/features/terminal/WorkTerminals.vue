<script setup lang="ts">
import { AnchoredOverlay, ui } from "@intentic/ui";
import { computed, ref } from "vue";
import { useWorkTerminals } from "../../models/terminal/useWorkTerminals";
import WorkRows from "./running/WorkRows.vue";
import { useT } from "@intentic/ui/i18n";

// Popover listing work in progress (agent Bash shells, daemon job sessions, one-shot runs) instead of tabbing into the
// strip, and under it the jobs that have just ended: a finished check is the one whose pane you want, and it leaves the
// strip the moment you look away. Hidden until there is something to say. Revealing a row tabs it; there is no Stop here.

const t = useT();

const { rows, finished } = useWorkTerminals();
// Anchored, not a Popover, so the overlay follows a popped-out terminal window instead of its edge.
const trigger = ref<HTMLButtonElement | null>(null);
const panelOpen = ref(false);
// Nothing running is a different claim from nothing to show: the button stays for the finished rows, unlit.
const live = computed(() => rows.value.length > 0);
</script>

<template>
    <button
        v-if="live || finished.length > 0"
        ref="trigger"
        type="button"
        :class="ui.iconButton()"
        :aria-expanded="panelOpen"
        @click="panelOpen = !panelOpen"
        v-tooltip.top="t(`terminal.words.workTerminals`)"
        :aria-label="t(`terminal.words.workTerminals`)"
    >
        <Icon name="wave-pulse" class="text-xs" :class="live ? 'text-link' : 'text-muted'" />
    </button>

    <AnchoredOverlay v-model="panelOpen" :anchor="trigger ?? undefined" side="bottom" cross="end">
        <div class="flex w-80 flex-col p-1">
            <WorkRows @opened="panelOpen = false" />
        </div>
    </AnchoredOverlay>
</template>
