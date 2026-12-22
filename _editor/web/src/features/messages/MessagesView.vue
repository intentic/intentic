<script setup lang="ts">
import { Button, EmptyState, RowNote, SplitView } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useTier } from "../../client/sandbox/useTier";
import { here, page } from "../../lib/routes/links";
import { operationAt } from "../../workbench/operations/operations";
import { contactWork } from "../../models/messages/contactWrites";
import { chatList } from "../../models/messages/conversations";
import { messagesServed, useContactTasks, useContacts, useThreads, useWriting } from "../../models/messages/useMessages";
import { isOlderKey } from "../../models/messages/olderSandboxes";
import { olderWork, useOlderSandboxes } from "../../models/messages/useOlderSandboxes";
import AddContact from "./contacts/AddContact.vue";
import ContactRequest from "./contacts/ContactRequest.vue";
import Conversation from "./conversation/Conversation.vue";
import ContactList from "./list/ContactList.vue";
import OlderSandboxPane from "./contacts/OlderSandboxPane.vue";

// THE MESSAGES PAGE: a messenger rather than a settings page (2026-11-30,
// the owner's call). The contacts are the split's index, docked beside the shell's rail: sandboxes asking to be one first,
// then everyone this sandbox talks with, the most recently active first. Picking one opens the conversation with it as
// the document (`messages/<contact>`, so a link lands on it and Back leaves it), every thread with it as one timeline
// and the tasks it handed this sandbox as cards in it. A request opens its answer in the same place; Add contact opens the
// two ways to add one (`?add`). On a narrow pane the list and the open conversation take turns. Older sandboxes, from
// before contacts, close the list (`messages/card:<id>`, `messages/link:<id>`), each opening what its link allows; a
// daemon from before contacts draws only those.

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip } = useTier();

const { contacts } = useContacts();
const { threads, loaded } = useThreads();
const { tasks } = useContactTasks();
const writing = useWriting();
const list = computed(() => chatList(contacts.value, threads.value, tasks.value));
const { older, find } = useOlderSandboxes();

const picked = computed((): string | undefined => {
    const param = route.params[`contact`];
    return param === undefined || param === `` || Array.isArray(param) ? undefined : param;
});
const adding = computed(() => route.query[`add`] !== undefined);
const request = computed(() => list.value.requests.find((contact) => contact.id === picked.value));
const partner = computed(() => list.value.partners.find((each) => each.id === picked.value));
const olderPicked = find(picked);
const detailOpen = computed(() => adding.value || picked.value !== undefined);
// Every pane heads itself; only the note about a contact that is gone does not.
const detailHeads = computed(() => adding.value || (request.value ?? partner.value ?? olderPicked.value) !== undefined);

// Picking a contact and Add contact are links (the list's rows, the buttons below). A pane that is finished (added,
// declined, blocked, closed) takes its own entry's place, so Back never returns to a pane that is done.
const addLink = computed(() => here(page.messages(undefined, { query: { add: `1` } })));
const show = (contact: string | undefined): void => void router.replace(here(page.messages(contact)));

// The refreshed list can take the request or info pane off screen before its write returns. Only leave a
// conversation that is still selected, and only on a transition from running to done.
// An older sandbox's link revoked or card removed (`end`) leaves its pane the same way.
const selectedWork = computed(() => {
    const id = picked.value;
    if (id === undefined || adding.value) {
        return undefined;
    }
    return isOlderKey(id) ? operationAt(olderWork(id)) : operationAt(contactWork(id));
});
watch([picked, () => selectedWork.value?.state], ([id, state], [was, before]) => {
    const tag = selectedWork.value?.tag;
    if (id === was && before === `running` && state === `done` && (tag === `block` || tag === `remove` || tag === `end`)) {
        show(undefined);
    }
});
</script>

<template>
    <div v-if="!messagesServed() && older.length === 0" class="p-(--ui-page-padding)">
        <RowNote variant="empty">{{ t(`sandbox.messages.tooOld`) }}</RowNote>
    </div>
    <SplitView v-else :title="t(`sandbox.messages.view.title`)" mobile="swap" :detail-open="detailOpen" :detail-heads="detailHeads" scroll="panes">
        <template #info>
            <Button :label="t(`sandbox.messages.view.add`)" size="small" tier="boring" data-add-contact :as="RouterLink" :to="addLink">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>
        <template #rail>
            <ContactList :list="list" :older="older" :picked="picked" :writing="writing" :loaded="loaded" />
        </template>
        <template #detail="{ compact }">
            <AddContact v-if="adding" :manages="canShip" :compact="compact" @done="show" @cancel="show(undefined)" />
            <ContactRequest v-else-if="request" :key="request.id" :contact="request" :manages="canShip" :compact="compact" @closed="show(undefined)" />
            <Conversation v-else-if="partner" :key="partner.id" :partner="partner" :compact="compact" @closed="show(undefined)" />
            <OlderSandboxPane v-else-if="olderPicked" :key="olderPicked.key" :older="olderPicked" :compact="compact" @closed="show(undefined)" />
            <EmptyState
                v-else
                class="flex-1"
                icon="users"
                size="page"
                :title="picked === undefined ? t(`sandbox.messages.view.pickOne`) : t(`sandbox.messages.view.gone`)"
                :line="list.partners.length === 0 && list.requests.length === 0 ? t(`sandbox.messages.view.noneYet`) : ``"
            >
                <template v-if="list.partners.length === 0 && list.requests.length === 0" #actions>
                    <Button :label="t(`sandbox.messages.view.add`)" tier="accent" size="small" :as="RouterLink" :to="addLink">
                        <template #icon><Icon name="plus" /></template>
                    </Button>
                </template>
            </EmptyState>
        </template>
    </SplitView>
</template>
