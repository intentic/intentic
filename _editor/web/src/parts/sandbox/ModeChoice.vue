<!-- WHO HANDLES THE CODE HERE: the two ways a sandbox runs (@intentic/constants sandbox-mode.ts) as a pair of rows. Asked
     where a sandbox is made (features/setup/add/AddSandboxForm.vue) and where it is changed (the Overview's
     SandboxModeRow.vue), with the same words in both places, so the answer given at the start is the one found later.
     Drawn by the kit's ChoiceRows, as every answer of its kind is. Each row's note names its mode ("Hands-off"), which is
     the word the sandbox's settings use for it afterwards. -->
<script setup lang="ts">
import type { SandboxMode } from "@intentic/constants";
import { type ChoiceRow, ChoiceRows } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

defineProps<{
    /** The id of the label naming the question. */
    labelledBy: string;
}>();
const mode = defineModel<SandboxMode>({ required: true });

const t = useT();

// Hands-off first: the answer that asks nothing more of the reader afterwards.
const OPTIONS = computed(
    () =>
        [
            { value: `hands-off`, title: t(`sandbox.mode.handsOff.title`), note: t(`sandbox.mode.handsOff.note`) },
            { value: `hands-on`, title: t(`sandbox.mode.handsOn.title`), note: t(`sandbox.mode.handsOn.note`) },
        ] satisfies ChoiceRow<SandboxMode>[],
);
</script>

<template>
    <ChoiceRows v-model="mode" :options="OPTIONS" :labelled-by="labelledBy" data-sandbox-mode />
</template>
