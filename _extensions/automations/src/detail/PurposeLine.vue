<!-- What an automation is for, whole and in reading size: the row over it cuts this to what fits. Changed where it is read. -->
<script setup lang="ts">
import type { Automation, AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { ui } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import PropertyPopover from "../properties/PropertyPopover.vue";
import { EDITABLE_VALUE } from "../properties/propertyLook";
import { useAutomationPatch } from "../properties/useAutomationPatch";
import { t } from "../i18n.js";

const props = defineProps<{
    automation: AutomationSummary;
    // Its note as the row says it, without the shelf's name in front.
    purpose: string;
}>();

const anchor = ref<HTMLElement>();
const open = ref(false);
const draft = ref(``);
const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));

const begin = (): void => {
    draft.value = props.automation.note ?? ``;
    error.value = undefined;
    open.value = true;
};
// Blank takes the note off, and the row goes by the first line of its instructions again (grouping.ts gistOf).
const save = async (): Promise<void> => {
    if (saving.value) {
        return;
    }
    const note = draft.value.trim();
    const saved = await patch((stored) => {
        const next: Automation = { ...stored, note };
        if (note === ``) {
            delete next.note;
        }
        return next;
    });
    if (saved) {
        open.value = false;
    }
};
</script>

<template>
    <button ref="anchor" type="button" :class="EDITABLE_VALUE" :aria-label="t(`purposeLine.change`, { now: purpose })" @click="begin">
        <span class="text-base leading-relaxed break-words text-content">{{ purpose }}</span>
    </button>
    <PropertyPopover v-model="open" :anchor="anchor" :header="t(`purposeLine.purpose`)" :saving="saving" :error="error" @save="save">
        <label class="ui-field">
            <span class="ui-field-label">{{ t(`purposeLine.purpose`) }}</span>
            <textarea v-model="draft" rows="3" maxlength="200" :class="ui.input()" @keydown.enter.exact.prevent="save"></textarea>
        </label>
    </PropertyPopover>
</template>
