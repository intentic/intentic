<!-- Whom to bring into the call: the contacts of the sandbox it was started at that may be rung, a press each. -->
<script setup lang="ts">
import { Avatar, ResponsiveOverlay } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { callableInto, type CurrentCall, inviteToCall } from "../../models/calls/useCalls";
import { sandboxAvatar } from "../../models/messages/sandboxFace";

const { call, anchor } = defineProps<{ anchor: HTMLElement | undefined; call: CurrentCall }>();
const open = defineModel<boolean>({ required: true });
const t = useT();
const contacts = computed(() => callableInto(call));
const ring = (contact: string): void => {
    open.value = false;
    void inviteToCall(contact);
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" :header="t(`calls.add`)" side="top" cross="center" panel-class="w-64 p-1.5">
        <ul v-if="contacts.length > 0" class="flex max-h-80 flex-col overflow-y-auto">
            <li v-for="contact in contacts" :key="contact.id">
                <button
                    type="button"
                    class="flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-md px-2 text-left text-sm text-content transition-colors hover:bg-content/6 max-md:h-12"
                    :data-invite="contact.id"
                    @click="ring(contact.id)"
                >
                    <Avatar :size="26" :name="contact.name" v-bind="sandboxAvatar(contact.fingerprint, contact.id)" aria-hidden="true" />
                    <span class="min-w-0 truncate">{{ contact.name }}</span>
                </button>
            </li>
        </ul>
        <p v-else class="px-2 py-3 text-sm text-muted">{{ t(`calls.nobody`) }}</p>
    </ResponsiveOverlay>
</template>
