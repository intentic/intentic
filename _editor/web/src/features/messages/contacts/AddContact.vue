<script setup lang="ts">
import { Avatar, Button, Row, RowGroup, RowNote, SearchBar, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from "vue";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";
import { pairableSandboxes } from "../../../components/linkPairing";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import { directoryServed } from "../../../models/messages/directory";
import { contactAt, typedAddress } from "../../../models/messages/newContact";
import { useContactRequest } from "../../../models/messages/contactWrites";
import { useContacts } from "../../../models/messages/useMessages";
import DirectoryResults from "./DirectoryResults.vue";
import OwnSandboxes from "./OwnSandboxes.vue";
import OlderSandboxAdd from "./OlderSandboxAdd.vue";
import RequestComposer from "./RequestComposer.vue";
import AddContactExplainer from "./AddContactExplainer.vue";

// ADDING A CONTACT, in the Messages page's document pane (`?add`), as a messenger starts a new chat: one field, which finds
// one of the reader's own sandboxes by name (listed under it, each a press from being a contact, with nothing to wait
// for) or takes someone else's address, which opens a request to it right there, written as the first message to them.
// An address that already is a contact offers its conversation instead, and one of the reader's own sandboxes is found
// in the list rather than sent a request it does not need. Below the reader's own sandboxes is the platform's directory
// (DirectoryResults.vue): its most recently listed sandboxes as the pane opens, with an invitation to list this one too,
// and what the words find once they are no address; a card's Add puts its address in the field, which opens the same
// request box, so a person still writes and sends it. Done opens the conversation with the new contact. Last, while the
// field is empty, a maintainer's way to an older sandbox, one from before contacts (OlderSandboxAdd.vue).

const props = defineProps<{
    /** The reader may add by address: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
    compact?: boolean;
}>();
const emit = defineEmits<{ done: [contact: string]; cancel: [] }>();

const t = useT();
const { mobile } = useDevice();
const { contacts } = useContacts();
const { sandboxes } = useSandbox();
const here = useSandboxScope();

const query = ref(``);
const address = computed(() => typedAddress(query.value));
// What the typed address already is here. One of the reader's own sandboxes is found in their list, which says whether it
// is a contact already; any other contact is offered on its own; anything else is someone to send a request to.
const ownAt = computed(
    () => address.value !== undefined && pairableSandboxes(sandboxes.value, here.id.value).some((sandbox) => typedAddress(sandbox.daemonUrl) === address.value),
);
const known = computed(() => (address.value === undefined || ownAt.value ? undefined : contactAt(contacts.value, address.value)));
const requestable = computed(() => address.value !== undefined && known.value === undefined && !ownAt.value);

const search = useTemplateRef<InstanceType<typeof SearchBar>>(`search`);
const composer = useTemplateRef<InstanceType<typeof RequestComposer>>(`composer`);
// The field is what the pane is for, so it takes the keys at once; a phone's keyboard would cover the list, so not there.
onMounted(() => {
    if (!mobile.value) {
        search.value?.focus();
    }
});
const { send, sending, notice, added } = useContactRequest(() => address.value);
watch([address, added], ([to, id], [before]) => {
    if (id !== undefined && to === before) {
        emit(`done`, id);
    }
});
// A directory card picked: its address goes in the field as if typed, and the note is the next thing to write.
const pick = async (picked: string): Promise<void> => {
    query.value = picked;
    await nextTick();
    composer.value?.focus();
};
// Enter on an address goes on to the note, the next thing to write.
const onEnter = (): void => {
    if (requestable.value && props.manages) {
        composer.value?.focus();
    }
};
</script>

<template>
    <section class="flex flex-col gap-5 overflow-y-auto" data-add-pane>
        <header class="flex min-h-9 shrink-0 items-center gap-2 border-b border-line-subtle pb-3">
            <button v-if="compact" type="button" :class="ui.iconButton({ size: `md` }, `-ml-1 shrink-0`)" :aria-label="t(`sandbox.messages.chat.back`)" @click="emit(`cancel`)">
                <Icon name="arrow-left" />
            </button>
            <h2 class="shrink-0 text-sm font-semibold text-content">{{ t(`sandbox.messages.view.add`) }}</h2>
            <AddContactExplainer :manages />
            <button
                v-if="!compact"
                type="button"
                :class="ui.iconButton({ size: `md` }, `ml-auto shrink-0`)"
                :aria-label="t(`ui.action.close`)"
                v-tooltip.bottom="t(`ui.action.close`)"
                data-add-close
                @click="emit(`cancel`)"
            >
                <Icon name="times" />
            </button>
        </header>
        <div class="flex w-full max-w-xl flex-col gap-6">
            <SearchBar
                ref="search"
                v-model="query"
                variant="field"
                clearable
                :placeholder="manages ? t(`sandbox.messages.add.search`) : t(`sandbox.messages.add.searchOwn`)"
                :aria-label="manages ? t(`sandbox.messages.add.search`) : t(`sandbox.messages.add.searchOwn`)"
                autocomplete="off"
                spellcheck="false"
                data-add-search
                @keydown.enter.prevent="onEnter"
            />
            <RowGroup v-if="known">
                <Row lead="face" :title="known.name" :description="`${known.address} · ${known.state === `blocked` ? t(`sandbox.messages.pair.blocked`) : t(`sandbox.messages.pair.already`)}`" data-add-known>
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="known.name" :src="sandboxFace(known.fingerprint)" />
                    </template>
                    <template v-if="known.state !== `blocked`" #control>
                        <Button :label="t(`sandbox.messages.pair.open`)" size="small" tier="quiet" @click="emit(`done`, known.id)" />
                    </template>
                </Row>
            </RowGroup>
            <template v-else-if="requestable && address !== undefined">
                <RequestComposer v-if="manages" ref="composer" :key="address" :address="address" :sending="sending" :notice="notice" @send="send" />
                <RowNote v-else variant="empty">{{ t(`sandbox.messages.add.maintainersOnly`) }}</RowNote>
            </template>
            <OwnSandboxes v-if="address === undefined || ownAt" :query="query" @open="(id) => emit(`done`, id)" />
            <DirectoryResults v-if="address === undefined && directoryServed()" :query="query" :manages="manages" @pick="pick" @open="(id) => emit(`done`, id)" />
            <OlderSandboxAdd v-if="manages && query.trim() === ``" @done="(key) => emit(`done`, key)" />
        </div>
    </section>
</template>
