<!-- Which chat over there a message is for, in the composer: the one it answers unless another is picked, by the ids those chats wrote under. -->
<script setup lang="ts">
import { Picker, type PickerOption } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

const { chats, answered } = defineProps<{
    /** The chats there that wrote here, the last to write first. */
    chats: readonly string[];
    /** The one that hears it with none picked; none leaves it waiting in their Contacts. */
    answered: string | undefined;
}>();
const chat = defineModel<string | undefined>({ required: true });

const t = useT();
const AUTO = ``;
const options = computed((): PickerOption[] => [
    answered === undefined
        ? { value: AUTO, label: t(`sandbox.contacts.follows.toContacts`), hint: t(`sandbox.contacts.follows.toContactsHint`) }
        : { value: AUTO, label: answered, hint: t(`sandbox.contacts.follows.toAnswered`) },
    ...chats.filter((id) => id !== answered).map((id): PickerOption => ({ value: id, label: id })),
]);
const picked = computed({
    // One picked that is the answered one now is no other choice.
    get: () => (chat.value === undefined || chat.value === answered ? AUTO : chat.value),
    set: (value: string | undefined) => {
        chat.value = value === undefined || value === AUTO ? undefined : value;
    },
});
const shown = computed(() => t(`sandbox.contacts.follows.to`, { chat: picked.value === AUTO ? (answered ?? t(`sandbox.contacts.follows.toContacts`)) : picked.value }));
</script>

<template>
    <!-- With one chat to write to there is nothing to pick, only where it goes to say. -->
    <span v-if="options.length === 1" class="min-w-0 max-w-56 truncate px-2.5 text-2xs text-muted" data-to-chat>{{ shown }}</span>
    <Picker
        v-else
        v-model="picked"
        variant="ghost"
        :options="options"
        :trigger-label="shown"
        :aria-label="t(`sandbox.contacts.follows.toLabel`)"
        :header="t(`sandbox.contacts.follows.toLabel`)"
        class="h-8 min-w-0 max-w-56 px-2.5 text-2xs text-muted max-md:h-11"
        data-to-chat
    />
</template>
