<!-- Who a pairing with one of the reader's own sandboxes is for: the two sandboxes as themselves, or the reader's own route between them. -->
<script setup lang="ts">
import { Picker, type PickerOption } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const scope = defineModel<`sandbox` | `person`>({ required: true });

const t = useT();
const scopes = computed((): readonly PickerOption<`sandbox` | `person`>[] => [
    { value: `sandbox`, label: t(`sandbox.messages.pair.asSandbox`), hint: t(`sandbox.messages.pair.asSandboxHint`) },
    { value: `person`, label: t(`sandbox.messages.pair.forMe`), hint: t(`sandbox.messages.pair.forMeHint`) },
]);
</script>

<template>
    <Picker v-model="scope" :options="scopes" variant="ghost" :aria-label="t(`sandbox.messages.pair.speaksAs`)" :header="t(`sandbox.messages.pair.speaksAs`)" data-pair-scope />
</template>
