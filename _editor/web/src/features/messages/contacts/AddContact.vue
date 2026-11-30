<script setup lang="ts">
import { Section, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import AddContactForm from "./AddContactForm.vue";
import PairContactForm from "./PairContactForm.vue";

// ADDING A CONTACT, in the Messages page's document pane (`?add`): the two ways there are, each with its own form. Pair
// with one of the reader's own sandboxes (both sides signed in, so nothing to compare), or send a request to any address,
// the handshake, a maintainer's. Done opens the conversation with the new contact, waiting for its accept.

defineProps<{
    /** The reader may add by address: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
    compact?: boolean;
}>();
const emit = defineEmits<{ done: [contact: string]; cancel: [] }>();

const t = useT();
</script>

<template>
    <div class="flex flex-col gap-6 overflow-y-auto" data-add-pane>
        <header class="flex items-center gap-3">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`cancel`)">
                <Icon name="arrow-left" />
            </button>
            <h2 class="text-base font-semibold text-content">{{ t(`sandbox.messages.view.add`) }}</h2>
        </header>
        <Section :label="t(`sandbox.messages.contacts.pair`)">
            <PairContactForm @done="(id) => emit(`done`, id)" @cancel="emit(`cancel`)" />
        </Section>
        <Section v-if="manages" :label="t(`sandbox.messages.contacts.addByAddress`)">
            <AddContactForm @done="(id) => emit(`done`, id)" @cancel="emit(`cancel`)" />
        </Section>
    </div>
</template>
