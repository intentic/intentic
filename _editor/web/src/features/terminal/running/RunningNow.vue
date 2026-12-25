<script setup lang="ts">
import { ResponsiveOverlay, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useBackgroundProcesses } from "../../../models/terminal/useBackgroundProcesses";
import { useWorkTerminals } from "../../../models/terminal/useWorkTerminals";
import ProcessRows from "./ProcessRows.vue";
import WorkRows from "./WorkRows.vue";

// The phone's one way to everything that runs beside its tabs: what the desktop's bar holds behind two buttons
// (WorkTerminals, BackgroundProcesses), in one sheet of thumb-high rows. Not drawn while there is nothing to list.

const t = useT();

// The terminal on screen, whose ask is already in front of the reader.
const { shown } = defineProps<{ shown?: string | undefined }>();

const { rows, finished } = useWorkTerminals();
const { rows: processes, failure } = useBackgroundProcesses();
const trigger = ref<HTMLButtonElement | null>(null);
const open = ref(false);

const worked = computed(() => rows.value.length + finished.value.length > 0);
// The one thing about them worth a mark while the sheet is shut: someone waits for a person, or a press failed.
const mark = computed(() => {
    if (rows.value.some((row) => row.asking === true && row.session !== shown)) {
        return `bg-warning`;
    }
    return processes.value.some((row) => failure(row) !== undefined) ? `bg-danger` : undefined;
});
</script>

<template>
    <button
        v-if="worked || processes.length > 0"
        ref="trigger"
        type="button"
        :class="ui.iconButton({ size: `xl` }, `relative`)"
        :aria-expanded="open"
        :aria-label="t(`shared.running`)"
        @click="open = true"
    >
        <Icon name="wave-pulse" class="text-base" :class="rows.length > 0 ? 'text-link' : 'text-muted'" />
        <span v-if="mark" class="absolute top-2 right-2 size-2 rounded-full" :class="mark"></span>
    </button>
    <ResponsiveOverlay v-model="open" :anchor="trigger ?? undefined" side="bottom" cross="end" panel-class="w-80 p-1">
        <div class="flex flex-col">
            <WorkRows @opened="open = false" />
            <ProcessRows v-if="processes.length > 0" :class="{ 'mt-1': worked }" @opened="open = false" />
        </div>
    </ResponsiveOverlay>
</template>
