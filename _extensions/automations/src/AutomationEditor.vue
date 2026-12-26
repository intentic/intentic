<script setup lang="ts">
import { AutomationSchema, type AutomationSummary, type AutomationTemplate } from "@intentic/sandbox-contract/schemas/automations";
import { Button, Icon, LeaveAsk, Notice, noticeOf } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { type AvailableSource, useWatchKinds } from "./catalog";
import AutomationFields from "./AutomationFields.vue";
import { useSandboxZone } from "./useAutomations";
import { useAutomationForm } from "./useAutomationForm";
import { formChange, SandboxSwitched, withoutRung } from "./properties/automationWrites";
import { useAutomationWrites } from "./properties/useAutomationPatch";
import { onSendKey } from "./sendKey";
import { t } from "./i18n.js";

// One automation's edit form, wherever it opens: in its row's drawer on the list, and in the card above the calendar.
// Loaded fresh on mount, discarded on Cancel, never half-typed against what the list shows as saved. No save-as-you-type:
// a half-typed Visitor chat would turn visitors away mid-keystroke. Its save is a change like any one setting's, in the
// same turn order (properties/automationWrites.ts): what it changed, made to the automation as it is stored by then, so a
// setting changed elsewhere while the form was open stays.

const props = defineProps<{
    automation: AutomationSummary;
    listenerSources: readonly AvailableSource[];
    templates: readonly AutomationTemplate[];
    // Opened from the automation it edits, which it covers: the way back to it, and Save, sit at the top of the form,
    // where the reader is, rather than only past its last field. The calendar's card has its own close.
    back?: boolean;
}>();
const emit = defineEmits<{ done: [] }>();

const form = useAutomationForm(
    computed(() => props.listenerSources),
    computed(() => props.templates),
    useSandboxZone(),
    useWatchKinds(),
);
form.load(props.automation);
// The copy the form opened on, which its save is measured against: without its rung, which only a change names.
const loaded = withoutRung(AutomationSchema.parse(props.automation));

// Discarded on Cancel, so left by any other way with something changed it asks.
const standing = (): string => JSON.stringify([form.words(), form.form.turnstileSecret]);
const opened = standing();
const changed = computed(() => standing() !== opened);

const write = useAutomationWrites();
const saving = ref(false);
const error = ref<string | undefined>(undefined);

const submit = async (): Promise<void> => {
    form.touchAll();
    if (!form.valid.value || saving.value) {
        return;
    }
    error.value = undefined;
    saving.value = true;
    try {
        await write(loaded.id, formChange(loaded, form.build()));
        emit(`done`);
    } catch (err) {
        error.value = err instanceof Error && !(err instanceof SandboxSwitched) ? err.message : t(`automationRow.couldntSave`);
    } finally {
        saving.value = false;
    }
};
const sendFromField = onSendKey(submit);
</script>

<template>
    <!-- Ctrl+Enter (⌘+Enter) in any of its fields is Save's: the prompt and the rules keep Enter for their lines. -->
    <div class="flex flex-col gap-3" @keydown="sendFromField">
        <div v-if="back" class="flex items-center gap-2 border-b border-line-subtle pb-3">
            <Button :label="t(`automationEditor.back`)" size="small" tier="quiet" @click="emit(`done`)">
                <template #icon><Icon name="arrow-left" /></template>
            </Button>
            <span class="min-w-0 flex-1 truncate text-xs text-subtle">{{ t(`automationEditor.allSettings`) }}</span>
            <Button tier="accent" :label="t(`automationRow.save`)" size="small" :loading="saving" @click="submit">
                <template #icon><Icon name="check" /></template>
            </Button>
        </div>
        <LeaveAsk :when="changed && !saving" @leave="emit(`done`)" />
        <Notice v-if="error" :of="noticeOf(error)" />
        <AutomationFields :state="form" :name-locked="true" />
        <!-- Match the composer's footer size because this is a form submit. -->
        <div class="flex items-center justify-end gap-2 border-t border-line-subtle pt-3">
            <Button :label="t(`automationRow.cancel`)" tier="quiet" @click="emit(`done`)" />
            <Button tier="accent" :label="t(`automationRow.save`)" :loading="saving" @click="submit">
                <template #icon><Icon name="check" /></template>
            </Button>
        </div>
    </div>
</template>
