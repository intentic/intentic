<!-- What runs when a draft fires, the page's second axis, in a line ("A new agent", "Continues Weekly review", "Your assistant", "Notifies you"); pressed, the panel where that is chosen. -->
<script setup lang="ts">
import { Picker, type PickerOption } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { since } from "../cronSchedule";
import ChoiceList from "../properties/ChoiceList.vue";
import PropertyPopover from "../properties/PropertyPopover.vue";
import PropertyRow from "../properties/PropertyRow.vue";
import { EDITABLE_VALUE } from "../properties/propertyLook";
import AssistantPicker from "../fields/AssistantPicker.vue";
import { useAssistants, useConversations } from "../useAutomations";
import type { AutomationFormState } from "../useAutomationForm";
import { t } from "../i18n.js";

const props = defineProps<{ state: AutomationFormState }>();
const { form, targetKinds, effectiveTarget, conversationError, memberError, touched, markTouched } = props.state;

const CHOICES = computed(() =>
    [
        { value: `agent` as const, title: t(`axes.agent`), note: t(`automationFields.targetCaption.agent`) },
        { value: `conversation` as const, title: t(`thenProperty.conversation`), note: t(`automationFields.targetCaption.conversation`) },
        { value: `assistant` as const, title: t(`thenProperty.assistant`), note: t(`automationFields.targetCaption.assistant`) },
        { value: `notify` as const, title: t(`automationRow.notifiesYou`), note: t(`automationFields.targetCaption.notify`) },
    ].filter(({ value }) => targetKinds.value.includes(value)),
);

// The board's conversations by title, newest first; read only while that target is picked.
const { conversations, titleOf } = useConversations(computed(() => form.target === `conversation`));
const conversationOptions = computed<readonly PickerOption[]>(() =>
    conversations.value.map((conversation) => ({ value: conversation.id, label: conversation.title ?? conversation.id, description: since(conversation.updatedAt) })),
);

const { assistantOf } = useAssistants(computed(() => form.target === `assistant`));

const said = computed(() => {
    if (effectiveTarget.value === `assistant`) {
        return form.member === `` ? t(`thenProperty.assistant`) : assistantOf(form.member);
    }
    if (effectiveTarget.value === `conversation`) {
        return form.conversationId === `` ? t(`thenProperty.pickConversation`) : t(`automationRow.continues`, { conversation: titleOf(form.conversationId) });
    }
    if (effectiveTarget.value === `extension`) {
        return t(`automationRow.wakesExtension`, { extension: form.extension, handler: form.handler });
    }
    return CHOICES.value.find((choice) => choice.value === effectiveTarget.value)?.title ?? ``;
});
const shownError = computed(() => (touched.has(`conversation`) ? conversationError.value : undefined) ?? (touched.has(`member`) ? memberError.value : undefined));

const anchor = ref<HTMLElement>();
const open = ref(false);
const answers = () => ({ target: form.target, conversationId: form.conversationId, member: form.member });
let before = answers();
const begin = (): void => {
    before = answers();
    open.value = true;
};
const cancel = (): void => {
    Object.assign(form, before);
};
const done = (): void => {
    markTouched(`conversation`);
    markTouched(`member`);
    open.value = false;
};
</script>

<template>
    <PropertyRow :label="t(`axes.runs`)">
        <button ref="anchor" type="button" :class="EDITABLE_VALUE" class="text-sm text-content" :aria-label="t(`thenProperty.change`, { now: said })" @click="begin">
            {{ said }}
            <span v-if="shownError" class="text-xs text-danger">{{ shownError }}</span>
        </button>

        <PropertyPopover v-model="open" :anchor="anchor" :header="t(`axes.runs`)" :can-save="conversationError === undefined && memberError === undefined" @save="done" @cancel="cancel">
            <ChoiceList v-model="form.target" :choices="CHOICES" :label="t(`axes.runs`)" />
            <Picker
                v-if="form.target === `conversation`"
                v-model="form.conversationId"
                :options="conversationOptions"
                :placeholder="t(`automationFields.pickConversation`)"
                :aria-label="t(`automationFields.conversationToContinue`)"
                class="ml-9 w-auto"
            />
            <AssistantPicker v-if="form.target === `assistant`" v-model="form.member" class="ml-9 w-auto" />
        </PropertyPopover>
    </PropertyRow>
</template>
