<!-- ONE PLACE A NEW SANDBOX CAN RUN, as a row of the form's "Where it runs" list (AddSandboxForm.vue): what it is (a
     machine's OS in its own colour, the cloud, this computer), its name with a tag where one sets it apart ("Always
     on"), and a line of a few words ("32 GiB · 16 cores", "40 hours left this month"), the OS in words on hover. One line
     each, so the list is scanned rather than read (2026-12-09). A row on the dialog's ground rather than a pill or a
     boxed tile: the pick is the tint and the filled circle, as the share dialog's choices are. -->
<script setup lang="ts">
import { BrandMark, CHOICE_MARK, StatusBadge } from "@intentic/ui";
import { computed } from "vue";
import type { AddOption } from "./useAddSandbox";

const { option, on } = defineProps<{ option: AddOption; on: boolean }>();
const emit = defineEmits<{ pick: [] }>();

// The note's parts ("Windows 11 · 32 GiB · 16 cores"), each kept whole: where two rows share a line the note breaks
// between facts, never inside one ("16 / cores"). A note of one part (a sentence) wraps as prose.
const SEPARATOR = ` · `;
const parts = computed(() => option.note?.split(SEPARATOR) ?? []);
</script>

<template>
    <button
        type="button"
        role="radio"
        :aria-checked="on"
        :tabindex="on ? 0 : -1"
        class="ui-row-select flex w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left max-md:py-2.5"
        :class="{ 'ui-row-select-on': on }"
        :data-add-sandbox-way="option.value"
        v-tooltip="option.hint"
        @click="emit(`pick`)"
    >
        <BrandMark :size="CHOICE_MARK" :name="option.label" :icon="option.mark?.icon ?? option.icon" :tint="option.mark?.tint" />
        <span class="flex min-w-0 flex-1 flex-col">
            <span class="flex min-w-0 items-center gap-2">
                <span class="truncate text-sm font-medium text-content" data-select-title>{{ option.label }}</span>
                <StatusBadge v-if="option.tag" variant="neutral" size="xs" :label="option.tag" class="shrink-0" data-add-sandbox-tag />
            </span>
            <span v-if="parts.length > 0" class="text-xs leading-snug text-muted">
                <template v-for="(part, index) in parts" :key="index"
                    ><span :class="parts.length > 1 ? `whitespace-nowrap` : ``">{{ part }}{{ index < parts.length - 1 ? SEPARATOR.trimEnd() : `` }}</span
                    >{{ index < parts.length - 1 ? ` ` : `` }}</template
                >
            </span>
        </span>
        <Icon :name="on ? `check-circle` : `circle`" class="shrink-0 text-sm" :class="on ? `text-accent` : `text-subtle`" />
    </button>
</template>
