<script setup lang="ts">
import { Button, EmptyState, RowNote, SplitView } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTier } from "../../client/sandbox/useTier";
import { here, page } from "../../lib/routes/links";
import { chatList } from "../../models/messages/conversations";
import { messagesServed, useContactTasks, useContacts, useThreads } from "../../models/messages/useMessages";
import AddContact from "./contacts/AddContact.vue";
import ContactRequest from "./contacts/ContactRequest.vue";
import Conversation from "./conversation/Conversation.vue";
import ContactList from "./list/ContactList.vue";

// THE MESSAGES PAGE (docs/architecture/messages.md, "The editor"): a messenger rather than a settings page (2026-11-30,
// the owner's call). The contacts are the split's index, docked beside the shell's rail: sandboxes asking to be one first,
// then everyone this sandbox talks with, the most recently active first. Picking one opens the conversation with it as
// the document (`messages/<contact>`, so a link lands on it and Back leaves it), every thread with it as one timeline
// and the tasks it handed this sandbox as cards in it. A request opens its answer in the same place; Add contact opens the
// two ways to add one (`?add`). On a narrow pane the list and the open conversation take turns.

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();

const { contacts } = useContacts();
const { threads, loaded } = useThreads();
const { tasks } = useContactTasks();
const list = computed(() => chatList(contacts.value, threads.value, tasks.value));

const picked = computed((): string | undefined => {
    const param = route.params[`contact`];
    return param === undefined || param === `` || Array.isArray(param) ? undefined : param;
});
const adding = computed(() => route.query[`add`] !== undefined);
const request = computed(() => list.value.requests.find((contact) => contact.id === picked.value));
const partner = computed(() => list.value.partners.find((each) => each.id === picked.value));
const detailOpen = computed(() => adding.value || picked.value !== undefined);

const open = (contact: string | undefined): void => void router.push(here(page.messages(contact)));
const startAdding = (): void => void router.push(here(page.messages(undefined, { query: { add: `1` } })));
</script>

<template>
    <div v-if="!messagesServed()" class="p-(--ui-page-padding)">
        <RowNote variant="empty">{{ t(`sandbox.messages.tooOld`) }}</RowNote>
    </div>
    <SplitView v-else :title="t(`sandbox.messages.view.title`)" mobile="swap" :detail-open="detailOpen" scroll="panes">
        <template #info>
            <Button :label="t(`sandbox.messages.view.add`)" size="small" tier="boring" data-add-contact @click="startAdding">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>
        <template #rail>
            <ContactList :list="list" :picked="picked" :loaded="loaded" @open="open" />
        </template>
        <template #detail="{ compact }">
            <AddContact v-if="adding" :manages="canShip" :compact="compact" @done="open" @cancel="open(undefined)" />
            <ContactRequest v-else-if="request" :key="request.id" :contact="request" :manages="canShip" :compact="compact" @closed="open(undefined)" />
            <Conversation v-else-if="partner" :key="partner.id" :partner="partner" :compact="compact" @closed="open(undefined)" />
            <EmptyState
                v-else
                class="flex-1"
                icon="users"
                size="page"
                :title="picked === undefined ? t(`sandbox.messages.view.pickOne`) : t(`sandbox.messages.view.gone`)"
                :line="list.partners.length === 0 && list.requests.length === 0 ? t(`sandbox.messages.view.noneYet`) : ``"
            >
                <template v-if="list.partners.length === 0 && list.requests.length === 0" #actions>
                    <Button :label="t(`sandbox.messages.view.add`)" tier="accent" size="small" @click="startAdding">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>
            </EmptyState>
        </template>
    </SplitView>
</template>
