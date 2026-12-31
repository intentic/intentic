<!-- One of this sandbox's chats, picked from a list hung off the press that opened it (a sheet on a phone), the latest to have worked first. -->
<script setup lang="ts">
import { PickerPanel, ResponsiveOverlay, useDevice } from "@intentic/ui";
import { computed } from "vue";
import { chatOption, chatsToPick } from "../../../models/contacts/chats/chatsHere";
import { useAgents } from "../../../models/fleet/useAgents";

const { anchor, header, without = [], cross = `start` } = defineProps<{
    anchor: HTMLElement | undefined;
    header: string;
    /** Chats not offered: the ones that have it already. */
    without?: readonly string[];
    cross?: `start` | `end`;
}>();
const emit = defineEmits<{ pick: [chat: string] }>();
const open = defineModel<boolean>({ required: true });

const { mobile } = useDevice();
const { fleet } = useAgents();
const options = computed(() => (open.value ? chatsToPick(fleet.value).filter(({ id }) => !without.includes(id)).map(chatOption) : []));
const pick = (chat: string): void => {
    open.value = false;
    emit(`pick`, chat);
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="header" side="bottom" :cross="cross" panel-class="w-80">
        <PickerPanel :options="options" :selected-value="undefined" :list-label="header" :autofocus="!mobile" data-chat-pick @pick="pick($event.value)" @close="open = false" />
    </ResponsiveOverlay>
</template>
