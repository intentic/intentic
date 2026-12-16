<script setup lang="ts">
import { Avatar, Button, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { useOperations } from "../../../workbench/operations/operations";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import { contactSections } from "../../../models/messages/messagesView";
import { contactsChanged, useContacts } from "../../../models/messages/useMessages";
import BlockedExplainer from "./BlockedExplainer.vue";

// SETTINGS ▸ MESSAGES ▸ BLOCKED: the sandboxes this one blocked, quietly, each by its face, name and address, to unblock.
// A blocked sandbox is answered as if accepted and nothing it sends is kept, so it never learns of the block; unblocking
// forgets it, and it may ask again. The conversations themselves are the Messages page's (features/messages/).

const t = useT();
const api = useMessagesApi();
const { contacts, loaded } = useContacts();
const blocked = computed(() => contactSections(contacts.value).blocked);

const removals = useOperations(`messages/unblock`);
const notice = computed(() => removals.all.value.at(-1)?.failure);
const unblock = (id: string) => removals.run(id, {
    what: t(`sandbox.messages.contacts.unblock`),
    failed: t(`sandbox.messages.contacts.unblockFailed`),
    task: async () => {
        await api.removeContact(id);
        await contactsChanged();
    },
});
</script>

<template>
    <RowGroup :label="t(`sandbox.messages.contacts.blocked`)" data-blocked>
        <template #info>
            <BlockedExplainer />
        </template>
        <template v-if="loaded.state === `ready`">
            <Row v-for="contact in blocked" :key="contact.id" lead="face" :title="contact.name" :description="contact.name === contact.address ? undefined : contact.address">
                <template #lead="{ mark }">
                    <Avatar :size="mark" :name="contact.name" :src="sandboxFace(contact.fingerprint)" idle />
                </template>
                <template #control>
                    <Button
                        :label="t(`sandbox.messages.contacts.unblock`)"
                        size="small"
                        tier="quiet"
                        :loading="removals.at(contact.id)?.state === `running`"
                        :disabled="removals.busy.value"
                        @click="unblock(contact.id)"
                    />
                </template>
            </Row>
            <RowNote v-if="blocked.length === 0" variant="empty">{{ t(`sandbox.messages.blocked.none`) }}</RowNote>
        </template>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
