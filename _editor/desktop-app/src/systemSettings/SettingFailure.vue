<script setup lang="ts">
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// A setting that could not be read or changed: what did not happen in the reader's words, over ic's own reason. Above the
// section's rows, so the row it is about stays where it was, showing what is still true.

const t = useT();
const { title } = defineProps<{ title: string }>();
/** Why, in ic's words; none while nothing went wrong. */
const reason = defineModel<string | undefined>({ required: true });
</script>

<template>
    <Notice v-if="reason !== undefined" tone="warning" class="text-xs" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="reason = undefined">
        <span class="block font-medium">{{ title }}</span>
        <span class="mt-0.5 block font-mono text-2xs break-words">{{ reason }}</span>
    </Notice>
</template>
