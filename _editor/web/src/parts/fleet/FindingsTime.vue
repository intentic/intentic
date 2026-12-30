<!-- When agents start on what was found through the day: together at one hour of the night, or each as it is found. The one
     editor for it, on the board's Up next row and in the settings. -->
<script setup lang="ts">
import { FINDINGS_START_DEFAULT, type FindingsStart } from "@intentic/sandbox-contract/schemas/findings";
import { ChoiceRows, TimeField } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import WordsEditor from "./WordsEditor.vue";

const { start } = defineProps<{ start: FindingsStart }>();
const emit = defineEmits<{ set: [start: FindingsStart] }>();

const t = useT();
const words = computed(() => (start.kind === `nightly` ? t(`agents.findingsTime.nightlyAt`, { time: start.at }) : t(`agents.findingsTime.atOnce`)));
const kinds = computed(() => [
    { value: `nightly` as const, title: t(`agents.findingsTime.nightly`) },
    { value: `at-once` as const, title: t(`agents.findingsTime.atOnce`) },
]);

const kind = ref<FindingsStart[`kind`]>(`nightly`);
const at = ref(``);
const takeOver = (): void => {
    kind.value = start.kind;
    at.value = start.kind === `nightly` ? start.at : FINDINGS_START_DEFAULT.kind === `nightly` ? FINDINGS_START_DEFAULT.at : ``;
};
const save = (): void => emit(`set`, kind.value === `at-once` ? { kind: `at-once` } : { kind: `nightly`, at: at.value });
</script>

<template>
    <WordsEditor :words="words" :title="t(`agents.findingsTime.title`)" :savable="kind === `at-once` || at !== ``" @opened="takeOver" @save="save">
        <ChoiceRows v-model="kind" :options="kinds" :label="t(`agents.findingsTime.title`)" across="never" />
        <TimeField v-if="kind === `nightly`" v-model="at" :aria-label="t(`agents.findingsTime.title`)" />
    </WordsEditor>
</template>
