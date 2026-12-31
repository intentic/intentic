<script setup lang="ts">
import { allLoaded, type Loaded } from "@intentic/extension-api";
import { Await, Button, EmptyState, SplitView, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useTier } from "../../client/sandbox/useTier";
import { here, page } from "../../lib/routes/links";
import { operationAt } from "../../workbench/operations/operations";
import { contactWork } from "../../models/contacts/contactWork";
import { chatList } from "../../models/contacts/conversations";
import { useContactTasks, useContacts, useThreads, useWriting } from "../../models/contacts/useMessages";
import { backTo } from "../../lib/routes/backTo";
import AddContact from "./contact/AddContact.vue";
import ContactRequest from "./contact/ContactRequest.vue";
import Conversation from "./conversation/Conversation.vue";
import ContactList from "./list/ContactList.vue";
import { contactGroups } from "./sources/contactSources";
import SourcedContact from "./sources/SourcedContact.vue";

// THE CONTACTS PAGE: a messenger rather than a settings page (2026-11-30,
// the owner's call). The contacts are the split's index, docked beside the shell's rail: sandboxes asking to be one first,
// then everyone this sandbox talks with, the most recently active first. Picking one opens the conversation with it as
// the document (`contacts/<contact>`, so a link lands on it and Back leaves it), every thread with it as one timeline
// and the tasks it handed this sandbox as cards in it. A request opens its answer in the same place; Add contact opens the
// two ways to add one (`?add`). Whoever an extension talks with, a visitor of the owner's website, is listed and answered
// here too, its conversation the extension's own (sources/contactSources.ts). On a narrow pane the list and the open conversation take turns.

const t = useT();
const route = useRoute();
const router = useRouter();
const { canShip, isGuest } = useTier();
const { mobile } = useDevice();

const { list: contacts, loaded: contactsRead } = useContacts();
const { threads, loaded: threadsRead } = useThreads();
const { tasks } = useContactTasks();
const writing = useWriting();
const list = computed(() => chatList(contacts.value, threads.value, tasks.value));
// The list is its contacts and what was said with each; a guest is never read the second (useThreads).
const loaded = computed((): Loaded<unknown> => (isGuest.value ? contactsRead.value : allLoaded([contactsRead.value, threadsRead.value])));
// Whether the picked one can be told from one that is gone: an extension's own are read apart, and a notification opens one
// of them before they are.
const known = computed((): Loaded<unknown> => (sourced.value.read || picked.value === undefined ? loaded.value : { state: `idle` }));

const picked = computed((): string | undefined => {
    const param = route.params[`contact`];
    return param === undefined || param === `` || Array.isArray(param) ? undefined : param;
});
const addSlot = computed(() => (mobile.value ? `actions` : `info`));
const adding = computed(() => route.query[`add`] !== undefined);
const request = computed(() => list.value.requests.find((contact) => contact.id === picked.value));
const partner = computed(() => list.value.partners.find((each) => each.id === picked.value));
const sourced = computed(contactGroups);
const theirs = computed(() =>
    sourced.value.groups
        .flatMap(({ sideView, entries }) => entries.map((entry) => ({ sideView, entry })))
        .find(({ entry }) => entry.id === picked.value),
);
const nobody = computed(() => list.value.partners.length === 0 && list.value.requests.length === 0 && sourced.value.groups.every(({ entries }) => entries.length === 0));
const detailOpen = computed(() => adding.value || picked.value !== undefined);
// Every pane heads itself, and has the whole of its side to lay out: a conversation's bar stands on the pane's top edge and
// the panes read down (DetailPane.vue) scroll to its sides. Only the note about a contact that is gone does neither.
const detailHeads = computed(() => adding.value || (request.value ?? partner.value ?? theirs.value) !== undefined);

// Picking a contact and Add contact are links (the list's rows, the buttons below). A pane that is finished gives way to
// what comes after it: the new contact's conversation takes its entry's place, and the list is a step back to where the
// pane was opened from it (backTo.ts), so Back never returns to a pane that is done.
const addLink = computed(() => here(page.contacts(undefined, { query: { add: `1` } })));
const show = (contact: string): void => void router.replace(here(page.contacts(contact)));
const showList = (): void => backTo(router, here(page.contacts()));

// A contact being removed is left at the press: nobody waits here for the daemon. A block is left once it is done, and the
// refreshed list can take its pane off screen before the write returns. Only a conversation still selected is left.
const selectedWork = computed(() => {
    const id = picked.value;
    return id === undefined || adding.value ? undefined : operationAt(contactWork(id));
});
watch([picked, () => selectedWork.value?.state], ([id, state], [was, before]) => {
    const tag = selectedWork.value?.tag;
    const over = tag === `remove` ? state === `running` : tag === `block` && before === `running` && state === `done`;
    if (id === was && state !== before && over) {
        showList();
    }
});
</script>

<template>
    <SplitView :title="t(`sandbox.contacts.view.title`)" mobile="swap" :detail-open="detailOpen" :detail-heads="detailHeads" :detail-bleeds="detailHeads" width="wide" scroll="panes">
        <!-- Beside the index's name; on a phone at the page's right edge, where every page has its own. -->
        <template #[addSlot]>
            <Button :label="t(`sandbox.contacts.view.add`)" size="small" tier="boring" data-add-contact :as="RouterLink" :to="addLink">
                <template #icon><Icon name="plus" /></template>
            </Button>
        </template>
        <template #rail>
            <ContactList :list="list" :sourced="sourced.groups" :picked="picked" :writing="writing" :loaded="loaded" />
        </template>
        <template #detail="{ compact }">
            <AddContact v-if="adding" :manages="canShip" :compact="compact" @done="show" @cancel="showList" />
            <ContactRequest v-else-if="request" :key="request.id" :contact="request" :manages="canShip" :compact="compact" @closed="showList" />
            <Conversation v-else-if="partner" :key="partner.id" :partner="partner" :compact="compact" @closed="showList" />
            <SourcedContact v-else-if="theirs" :key="theirs.entry.id" :side-view="theirs.sideView" :entry="theirs.entry" :compact="compact" @closed="showList" />
            <!-- Nobody is picked, or a link names somebody: which of the two notes is true, and whether there is anybody to
                 pick, is only known once the contacts are. Until then the pane is left blank, as it is beside them. -->
            <Await v-else :of="known">
                <template #fallback
                    ><span role="status" class="sr-only">{{ t(`ui.status.loading`) }}</span></template
                >
                <EmptyState
                    class="flex-1"
                    icon="users"
                    size="page"
                    :title="picked === undefined ? t(`sandbox.contacts.view.pickOne`) : t(`sandbox.contacts.view.gone`)"
                    :line="nobody ? t(`sandbox.contacts.view.noneYet`) : ``"
                >
                    <template v-if="compact && picked !== undefined" #actions>
                        <Button :label="t(`sandbox.contacts.chat.back`)" tier="accent" size="small" data-gone-back @click="showList" />
                    </template>
                    <template v-else-if="nobody" #actions>
                        <Button :label="t(`sandbox.contacts.view.add`)" tier="accent" size="small" :as="RouterLink" :to="addLink">
                            <template #icon><Icon name="plus" /></template>
                        </Button>
                    </template>
                </EmptyState>
            </Await>
        </template>
    </SplitView>
</template>
