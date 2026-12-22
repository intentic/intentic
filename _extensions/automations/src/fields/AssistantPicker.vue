<!-- Whose assistant an automation wakes: the sandbox's owner's to begin with, or anybody's who has access here. -->
<script setup lang="ts">
import { Picker, type PickerOption } from "@intentic/extension-ui";
import { computed, ref, watchEffect } from "vue";
import { t } from "../i18n.js";
import { useAssistants } from "../useAutomations";

const member = defineModel<string>({ required: true });
const { people, assistantOf } = useAssistants(ref(true));

const options = computed<readonly PickerOption[]>(() => {
    // Somebody without access any more stays pickable as themselves, so an edit does not silently re-point it.
    const listed = member.value === `` || people.value.includes(member.value) ? people.value : [...people.value, member.value];
    return listed.map((person) => ({ value: person, label: assistantOf(person) }));
});

watchEffect(() => {
    const owner = people.value[0];
    if (member.value === `` && owner !== undefined) {
        member.value = owner;
    }
});
</script>

<template>
    <Picker
        v-model="member"
        :options="options"
        :placeholder="t(`useAutomationForm.pickAssistant`)"
        :aria-label="t(`automationFields.whoseAssistant`)"
    />
</template>
