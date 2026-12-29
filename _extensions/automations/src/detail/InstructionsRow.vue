<!-- What the woken agent is told, one line until it is opened: it is written by agents and for them far more often than a
     person reads it. Opened, one document read and written in the same place, in the same type. There is no edit to start and
     no Save to press; it writes itself a moment after the typing stops. -->
<script setup lang="ts">
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { CopyButton, DisclosureRow, MarkdownDocument, useDevice, useTrimmedDraft } from "@intentic/extension-ui";
import { computed, nextTick, ref } from "vue";
import { useAutomationPatch } from "../properties/useAutomationPatch";
import { firstLineOf } from "../shelves/grouping";
import { t } from "../i18n.js";

const props = defineProps<{ automation: AutomationSummary }>();

// One that has done nothing yet is read for what it will do; from its first run on, for what it did.
const open = ref(props.automation.runs.length === 0);

// Shut, its first line, whose markdown nothing renders there.
const peek = computed(() => firstLineOf(props.automation.prompt).replaceAll(/[`*]|^#+\s/gu, ``));

// The text on screen, and what the document measures "unsaved" against; there again on return while it is not saved.
const { draft, stored: onDisk } = useTrimmedDraft(() => props.automation.prompt, `automations.instructions.${props.automation.id}`);

const { patch, error, saving } = useAutomationPatch(computed(() => props.automation));
const save = async (text: string): Promise<void> => {
    if (text.trim() === ``) {
        error.value = t(`instructionsSection.empty`);
        return;
    }
    await patch((stored) => ({ ...stored, prompt: text.trim() }));
};

// A phone writes markdown as its source (the kit's choice for reliable touch editing), which reads far worse than the
// rendered document. So there it reads rendered, and a tap on the text puts the source under the finger, caret placed;
// leaving it renders it again. A pointer has the rendered surface that takes a caret, so it is always live.
const box = ref<HTMLElement | null>(null);
const { mobile } = useDevice();
const touching = ref(false);
const editable = computed(() => !mobile.value || touching.value);
const touchToWrite = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : undefined;
    // A tap that followed a link, pressed a code block's button or selected words is reading, not asking to write.
    if (!mobile.value || touching.value || window.getSelection()?.toString() || target?.closest(`a, button`)) {
        return;
    }
    touching.value = true;
    void nextTick(() => box.value?.querySelector(`textarea`)?.focus());
};
const leaveTouch = (event: FocusEvent): void => {
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    // A refusal stays on screen beside the text it is about.
    if (!mobile.value || box.value?.contains(next) || error.value !== undefined) {
        return;
    }
    touching.value = false;
};
</script>

<template>
    <DisclosureRow v-model:open="open" :title="t(`instructionsSection.instructions`)" :description="open ? undefined : peek">
        <template v-if="open" #control>
            <CopyButton :text="automation.prompt" :aria-label="t(`instructionsSection.copy`)" />
        </template>
        <template #below>
            <div ref="box" @focusout="leaveTouch" @click="touchToWrite">
                <MarkdownDocument
                    v-model="draft"
                    :editable="editable"
                    save="auto"
                    frame="none"
                    :stored="onDisk"
                    :saving="saving"
                    :label="t(`instructionsSection.instructions`)"
                    @save="save"
                >
                    <template v-if="error" #note><span class="text-danger">{{ error }}</span></template>
                </MarkdownDocument>
            </div>
        </template>
    </DisclosureRow>
</template>
