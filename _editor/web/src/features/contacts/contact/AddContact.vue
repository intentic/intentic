<script setup lang="ts">
import type { S2sDirectoryHit } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, Row, RowGroup, RowNote, SearchBar, ui, useDevice, useKeptForm } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from "vue";
import { useOwnBar } from "../../../app/environments/nativeBar";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { pairableSandboxes } from "../../../components/ownSandboxes";
import { sandboxFace } from "../../../models/contacts/sandboxFace";
import { directoryServed, listingServed, searchWords } from "../../../models/contacts/directory";
import { contactAt, ownSandboxRows, typedAddress } from "../../../models/contacts/newContact";
import { useContactRequest } from "../../../models/contacts/contactWrites";
import { useContacts } from "../../../models/contacts/useMessages";
import DetailPane from "../DetailPane.vue";
import DirectoryResults from "./DirectoryResults.vue";
import ListingInvite from "./ListingInvite.vue";
import OwnSandboxes from "./OwnSandboxes.vue";
import RequestComposer from "./RequestComposer.vue";
import AddContactExplainer from "./AddContactExplainer.vue";

// ADDING A CONTACT, in the Contacts page's document pane (`?add`), as a messenger starts a new chat: one field, which stays
// in place while the rest scrolls, finds a person or a sandbox by name, or takes an address, which opens a request to it
// right there, written as the first message to them. An address that already is a contact offers its conversation
// instead, and one of the reader's own sandboxes is found in their list rather than sent a request it does not need.
// Under the field, the reader's own sandboxes are one line of faces, each a press from being a contact with nothing to
// wait for (OwnSandboxes.vue), and the rest of the pane is whom they do not know yet: the platform's directory
// (DirectoryResults.vue), people apart from projects, then an invitation to list this one too. A card's Add puts its
// address in the field, which opens the same request box, so a person still writes and sends it. Done opens the
// conversation with the new contact.

const props = defineProps<{
    /** The reader may add by address: a maintainer, as the daemon floors the handshake. */
    manages: boolean;
    compact?: boolean;
}>();
const emit = defineEmits<{ done: [contact: string]; cancel: [] }>();

const t = useT();
const { mobile } = useDevice();
useOwnBar(() => props.compact === true);
const { contacts, loaded: contactsRead } = useContacts();
const { sandboxes, activeSandboxId } = useSandbox();

const { words: query, clear: clearQuery } = useKeptForm(`messages.add`, () => ``);
const address = computed(() => typedAddress(query.value));
// What the typed address already is here. One of the reader's own sandboxes is found in their list, which says whether it
// is a contact already; any other contact is offered on its own; anything else is someone to send a request to.
const ownAt = computed(
    () => address.value !== undefined && pairableSandboxes(sandboxes.value, activeSandboxId.value).some((sandbox) => typedAddress(sandbox.daemonUrl) === address.value),
);
// What the pane shows under the reader's own sandboxes, by address, so the directory does not show it again.
const ownListed = computed(
    () => new Set(ownSandboxRows(pairableSandboxes(sandboxes.value, activeSandboxId.value), contacts.value, query.value).flatMap(({ sandbox }) => typedAddress(sandbox.daemonUrl) ?? [])),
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
        composer.value?.sent();
        clearQuery();
        emit(`done`, id);
    }
});
// The new contact is read before the send has ended, which takes the box away: its words go with the send all the same.
const request = async (note: string): Promise<void> => {
    const sent = composer.value?.sent;
    const ended = await send(note);
    if (ended?.state === `done`) {
        sent?.();
    }
};
// A directory card picked: its address goes in the field as if typed, and the note is the next thing to write, with whom
// it is to and what they say of themselves still in sight.
const picked = ref<S2sDirectoryHit>();
const to = computed(() => (picked.value?.card.address === address.value ? picked.value?.card : undefined));
const pick = async (hit: S2sDirectoryHit): Promise<void> => {
    picked.value = hit;
    query.value = hit.card.address;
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
    <DetailPane :scroll-key="query" data-add-pane>
        <template #head>
            <div class="flex items-center gap-2" :class="mobile ? `min-h-12` : `min-h-9`">
                <button v-if="compact" type="button" :class="ui.iconButton({ size: mobile ? `xl` : `md` }, mobile ? `-ml-2.5` : `-ml-1`)" :aria-label="t(`sandbox.contacts.chat.back`)" @click="emit(`cancel`)">
                    <Icon name="arrow-left" />
                </button>
                <h2 class="shrink-0 text-sm font-semibold text-content">{{ t(`sandbox.contacts.view.add`) }}</h2>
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
            </div>
            <SearchBar
                ref="search"
                v-model="query"
                variant="field"
                clearable
                :placeholder="manages ? t(`sandbox.contacts.add.search`) : t(`sandbox.contacts.add.searchOwn`)"
                :aria-label="manages ? t(`sandbox.contacts.add.search`) : t(`sandbox.contacts.add.searchOwn`)"
                autocomplete="off"
                spellcheck="false"
                data-add-search
                @keydown.enter.prevent="onEnter"
            />
        </template>
        <div class="flex flex-col gap-6">
            <RowGroup v-if="known">
                <Row lead="face" :title="known.name" :description="`${known.address} · ${known.state === `blocked` ? t(`sandbox.contacts.pair.blocked`) : t(`sandbox.contacts.pair.already`)}`" data-add-known>
                    <template #lead="{ mark }">
                        <Avatar :size="mark" :name="known.name" :src="sandboxFace(known.fingerprint)" />
                    </template>
                    <template v-if="known.state !== `blocked`" #control>
                        <Button :label="t(`sandbox.contacts.pair.open`)" size="small" tier="quiet" @click="emit(`done`, known.id)" />
                    </template>
                </Row>
            </RowGroup>
            <template v-else-if="requestable && address !== undefined">
                <RequestComposer v-if="manages" ref="composer" :key="address" :address="address" :to="to" :sending="sending" :notice="notice" @send="request" />
                <RowNote v-else variant="empty">{{ t(`sandbox.contacts.add.maintainersOnly`) }}</RowNote>
            </template>
            <!-- Not before the contacts are read: until then each one that already is a contact would be offered as new. -->
            <OwnSandboxes v-if="(address === undefined || ownAt) && contactsRead.state !== `waiting`" :query="query" @open="(id) => emit(`done`, id)" />
            <template v-if="address === undefined && directoryServed()">
                <DirectoryResults :query="query" :manages="manages" :listed="ownListed" @pick="pick" @open="(id) => emit(`done`, id)" />
                <ListingInvite v-if="manages && listingServed() && searchWords(query) === ``" />
            </template>
        </div>
    </DetailPane>
</template>
