<script setup lang="ts">
import { SectionHeader, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type BackgroundProcessRow, useBackgroundProcesses, viewProcessLogs } from "../../../models/terminal/useBackgroundProcesses";

// What the sandbox keeps running on its own (managed processes, extension gateways, dockerd): status, read-only logs,
// explicit start and stop. The rows alone; what they open from is their holder's.

const t = useT();
const emit = defineEmits<{ opened: [] }>();

const { rows, pressing, failure, dismiss, start, stop } = useBackgroundProcesses();
// Up to three presses side by side: under a finger each is as big as its own target, so no two share one.
const { coarse } = useDevice();
const size = computed(() => (coarse.value ? `xl` : `sm`));

const openLogs = (row: BackgroundProcessRow): void => {
    emit(`opened`);
    viewProcessLogs(row);
};
</script>

<template>
    <SectionHeader :label="t(`terminal.backgroundProcesses.backgroundProcesses`)" density="dense" class="px-2 py-1.5 pointer-coarse:px-3" />
    <template v-for="row in rows" :key="row.id">
        <div class="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-overlay pointer-coarse:min-h-12 pointer-coarse:gap-1 pointer-coarse:py-0.5 pointer-coarse:pl-3">
            <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="row.running ? 'bg-success' : 'bg-content/25'"></span>
            <div class="min-w-0 flex-1 pointer-coarse:pl-2">
                <div class="truncate text-xs text-content pointer-coarse:text-sm">{{ row.name }}</div>
                <div v-if="row.extensionId" class="truncate text-2xs text-muted pointer-coarse:text-xs">{{ row.extensionId }}</div>
            </div>
            <button
                v-if="row.session"
                type="button"
                :class="ui.iconButton({ size }, `hover:bg-content/10`)"
                @click="openLogs(row)"
                v-tooltip.top="{ title: t(`ui.action.viewLogs`), note: t(`terminal.backgroundProcesses.readOnly`) }"
                :aria-label="t(`ui.action.viewLogs`)"
            >
                <Icon name="align-left" class="text-2xs pointer-coarse:text-sm" />
            </button>
            <button
                v-if="row.extensionId && !row.running"
                type="button"
                :class="ui.iconButton({ size }, `hover:bg-content/10`)"
                :disabled="pressing(row)"
                @click="start(row)"
                v-tooltip.top="t(`ui.action.start`)"
                :aria-label="t(`ui.action.start`)"
            >
                <Icon name="play" class="text-2xs pointer-coarse:text-sm" />
            </button>
            <button
                v-if="row.extensionId && row.running"
                type="button"
                :class="ui.iconButton({ size }, `hover:bg-content/10`)"
                :disabled="pressing(row)"
                @click="start(row)"
                v-tooltip.top="t(`ui.action.restart`)"
                :aria-label="t(`ui.action.restart`)"
            >
                <Icon name="refresh" class="text-2xs pointer-coarse:text-sm" />
            </button>
            <button
                v-if="row.running || (row.session && !row.extensionId)"
                type="button"
                :class="ui.iconButton({ size, tone: `danger` }, `hover:bg-content/10`)"
                :disabled="pressing(row)"
                @click="stop(row)"
                v-tooltip.top="t(`ui.action.stop`)"
                :aria-label="t(`ui.action.stop`)"
            >
                <Icon name="stop" class="text-2xs pointer-coarse:text-sm" />
            </button>
        </div>
        <div v-if="failure(row) !== undefined" class="flex items-start gap-2 px-2 pb-1.5 pl-6 text-2xs text-danger">
            <span class="min-w-0 flex-1 break-words">{{ failure(row)!.detail ?? failure(row)!.title }}</span>
            <button type="button" :class="ui.iconButton({ size }, `hover:bg-content/10`)" :aria-label="t(`ui.action.dismiss`)" @click="dismiss(row)">
                <Icon name="times" class="text-2xs pointer-coarse:text-sm" />
            </button>
        </div>
    </template>
</template>
