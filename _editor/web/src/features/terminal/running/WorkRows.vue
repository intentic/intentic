<script setup lang="ts">
import { SectionHeader, timeAgo } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { KINDS } from "../../../models/terminal/terminalMeta";
import { openWorkTerminal, useWorkTerminals, type WorkTerminalRow } from "../../../models/terminal/useWorkTerminals";

// What agents and the sandbox run in terminals of their own, one press from being a tab: what is live, then the jobs
// that have just ended, whose pane is the only record of them. The rows alone; what they open from is their holder's.

const t = useT();
const emit = defineEmits<{ opened: [] }>();

const { rows, finished } = useWorkTerminals();
const live = computed(() => rows.value.length > 0);

const open = (row: WorkTerminalRow): void => {
    emit(`opened`);
    openWorkTerminal(row.session);
};

// Time since last output, the one signal that separates a mid-command turn from a quietly-compiling install.
const lastOutput = (row: WorkTerminalRow): string | undefined =>
    row.activityAt > 0 ? t(`terminal.workTerminals.lastOutput`, { ago: timeAgo(row.activityAt, { days: true }) }) : undefined;
// A finished job's last output is when it ended, since the pane went quiet with it.
const endedAt = (row: WorkTerminalRow): string | undefined => (row.activityAt > 0 ? timeAgo(row.activityAt, { days: true }) : undefined);
const ROW = `flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-overlay active:bg-overlay pointer-coarse:min-h-12 pointer-coarse:gap-3 pointer-coarse:px-3`;
</script>

<template>
    <SectionHeader v-if="live" :label="t(`shared.running`)" density="dense" class="px-2 py-1.5 pointer-coarse:px-3" />
    <button v-for="row in rows" :key="row.session" type="button" :class="ROW" @click="open(row)">
        <!-- Live dot, then the kind glyph (sparkles for an agent shell, bolt for a job), from the same table the pills use. -->
        <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="row.asking ? 'bg-warning' : 'bg-link'"></span>
        <Icon :name="KINDS[row.kind].icon" class="shrink-0 text-2xs text-muted pointer-coarse:text-sm" />
        <span class="min-w-0 flex-1">
            <span class="block truncate text-xs text-content pointer-coarse:text-sm">{{ row.name }}</span>
            <span v-if="row.asking" class="block truncate text-2xs text-warning pointer-coarse:text-xs">{{ t(`shell.shellDesktop.agentNeedsHelp`) }}</span>
            <span v-else-if="lastOutput(row)" class="block truncate text-2xs text-muted pointer-coarse:text-xs">{{ lastOutput(row) }}</span>
        </span>
        <Icon name="arrow-up-right" class="shrink-0 text-2xs text-muted" />
    </button>
    <!--
        What just ran: kept out of the strip, kept within reach. The row goes when the daemon reaps the session, so what is offered here can
        always still be opened.
    -->
    <SectionHeader
        v-if="finished.length > 0"
        :label="t(`terminal.workTerminals.finished`)"
        density="dense"
        class="px-2 py-1.5 pointer-coarse:px-3"
        :class="live ? 'mt-1 border-t border-line-subtle pt-2' : undefined"
    />
    <button v-for="row in finished" :key="row.session" type="button" :class="ROW" @click="open(row)">
        <!-- Hollow dot against the live one above: same row, spent. -->
        <span class="h-1.5 w-1.5 shrink-0 rounded-full border border-subtle"></span>
        <Icon :name="KINDS[row.kind].icon" class="shrink-0 text-2xs text-subtle pointer-coarse:text-sm" />
        <span class="min-w-0 flex-1">
            <span class="block truncate text-xs text-muted pointer-coarse:text-sm">{{ row.name }}</span>
            <span v-if="endedAt(row)" class="block truncate text-2xs text-subtle pointer-coarse:text-xs">{{ endedAt(row) }}</span>
        </span>
        <Icon name="arrow-up-right" class="shrink-0 text-2xs text-subtle" />
    </button>
</template>
