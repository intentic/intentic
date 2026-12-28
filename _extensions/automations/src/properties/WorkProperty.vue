<!-- Where what its agents change goes: into the workspace as any agent's work does, or onto the conversation's card until a person accepts it. -->
<script setup lang="ts">
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { computed, ref } from "vue";
import ChoiceList from "./ChoiceList.vue";
import PropertyPopover from "./PropertyPopover.vue";
import PropertyRow from "./PropertyRow.vue";
import { EDITABLE_VALUE } from "./propertyLook";
import { useAutomationPatch } from "./useAutomationPatch";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary }>();

type Work = `usual` | `separate`;
const work = computed<Work>(() => (props.automation.keepSeparate === true ? `separate` : `usual`));
const CHOICES = computed(() => [
    { value: `usual` as const, title: t(`workProperty.usual`), note: t(`workProperty.usualNote`) },
    { value: `separate` as const, title: t(`workProperty.separate`), note: t(`workProperty.separateNote`) },
]);
const said = computed(() => (work.value === `separate` ? t(`workProperty.separate`) : t(`workProperty.usual`)));

const anchor = ref<HTMLElement>();
const open = ref(false);
const picked = ref<Work>(`usual`);
const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));

const begin = (): void => {
    picked.value = work.value;
    error.value = undefined;
    open.value = true;
};

const save = async (): Promise<void> => {
    const saved = await patch((stored) => {
        const next = { ...stored };
        delete next.keepSeparate;
        if (picked.value === `separate`) {
            next.keepSeparate = true;
        }
        return next;
    });
    if (saved) {
        open.value = false;
    }
};
</script>

<template>
    <PropertyRow :label="t(`workProperty.label`)">
        <button ref="anchor" type="button" :class="EDITABLE_VALUE" class="text-sm text-content" :aria-label="t(`workProperty.change`, { now: said })" @click="begin">
            {{ said }}
        </button>

        <PropertyPopover v-model="open" :anchor="anchor" :header="t(`workProperty.label`)" :saving="saving" :error="error" can-save @save="save">
            <ChoiceList v-model="picked" :choices="CHOICES" :label="t(`workProperty.label`)" />
        </PropertyPopover>
    </PropertyRow>
</template>
