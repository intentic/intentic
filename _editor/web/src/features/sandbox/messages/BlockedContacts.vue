<script setup lang="ts">
import { Avatar, Button, InfoHint, Notice, Row, RowGroup, RowNote } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef } from "vue";
import { useMessagesApi } from "../../../models/messages/messagesApi";
import { sandboxFace } from "../../../models/messages/sandboxFace";
import { contactSections } from "../../../models/messages/messagesView";
import { contactsChanged, useContacts } from "../../../models/messages/useMessages";

// SETTINGS ▸ MESSAGES ▸ BLOCKED: the sandboxes this one blocked, quietly, each by its face, name and address, to unblock.
// A blocked sandbox is answered as if accepted and nothing it sends is kept, so it never learns of the block; unblocking
// forgets it, and it may ask again. The conversations themselves are the Messages page's (features/messages/).

const t = useT();
const api = useMessagesApi();
const { contacts, loaded } = useContacts();
const blocked = computed(() => contactSections(contacts.value).blocked);

const unblocking = ref<string>();
const notice = shallowRef<ReturnType<typeof noticeFrom>>();
const unblock = async (id: string): Promise<void> => {
    unblocking.value = id;
    notice.value = undefined;
    try {
        await api.removeContact(id);
        await contactsChanged();
    } catch (error) {
        notice.value = noticeFrom(error, t(`sandbox.messages.contacts.unblockFailed`));
    } finally {
        unblocking.value = undefined;
    }
};
</script>

<template>
    <RowGroup :label="t(`sandbox.messages.contacts.blocked`)" data-blocked>
        <template #info>
            <InfoHint :label="t(`sandbox.messages.contacts.blocked`)">
                <span class="block text-xs text-content">{{ t(`sandbox.messages.blocked.about`) }}</span>
            </InfoHint>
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
                        :loading="unblocking === contact.id"
                        :disabled="unblocking !== undefined"
                        @click="unblock(contact.id)"
                    />
                </template>
            </Row>
            <RowNote v-if="blocked.length === 0" variant="empty">{{ t(`sandbox.messages.blocked.none`) }}</RowNote>
        </template>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
