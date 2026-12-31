<!-- WHERE A FILE GOES: this person's other sandboxes, whose Downloads it lands in, and their contacts, who get it as a
     message. A press on a sandbox sends; one on a contact opens a line for words to go with it. The row it was pressed on
     says how far it is, and then opens it there. Put away sooner, a receipt says the rest (models/send-to/sendFiles.ts). -->
<script setup lang="ts">
import { Avatar, Button, EmptyState, Icon, iconForEntry, RowGroup, SandboxLogo, SearchBar } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { recentSandboxes } from "../../client/sandbox/recentSandboxes";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useTier } from "../../client/sandbox/useTier";
import { farSandboxNote } from "../../components/ownSandboxes";
import { here, hereIn, page } from "../../lib/routes/links";
import { sandboxAvatar } from "../../models/contacts/sandboxFace";
import { useContacts, useThreads } from "../../models/contacts/useMessages";
import { forgetEnded, type Sending, sendingTo, startSend, stopSend, whatIsSent } from "../../models/send-to/sendFiles";
import { contactsToSendTo, named, sandboxesToSendTo, type SendPlace } from "../../models/send-to/sendPlaces";
import { closeSendTo, type SendToAsk } from "../../models/send-to/sendToAsk";
import SendToFrame from "./SendToFrame.vue";
import SendToRow from "./SendToRow.vue";

const { ask } = defineProps<{ ask: SendToAsk }>();

const t = useT();
const router = useRouter();
const { isGuest, canWrite } = useTier();
const { sandboxes, activeSandboxId } = useSandbox();
const { contacts } = useContacts(() => !isGuest.value);
const { threads } = useThreads();

onMounted(forgetEnded);

const own = computed(() => sandboxesToSendTo(sandboxes.value, activeSandboxId.value, recentSandboxes.value));
const people = computed(() => (isGuest.value ? [] : contactsToSendTo(contacts.value, threads.value, own.value)));

// Few enough to be seen at once need no field.
const LISTED = 8;
const typed = ref(``);
const long = computed(() => own.value.length + people.value.length > LISTED);
const ownShown = computed(() => named(own.value, typed.value));
const peopleShown = computed(() => named(people.value, typed.value));
const nothing = computed(() => own.value.length === 0 && people.value.length === 0);

const size = computed(() => {
    const sizes = ask.items.map((item) => item.size);
    return sizes.some((bytes) => bytes === undefined) ? undefined : sizes.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0);
});
const only = computed(() => (ask.items.length === 1 ? ask.items[0] : undefined));

const go = (there: NonNullable<Sending[`there`]>): void => {
    closeSendTo();
    void router.push(hereIn(there.sandbox, there.page));
};
const send = (place: SendPlace, text = ``): void => void startSend(ask.items, place, { text, go });
const writing = ref<string>();
const HERE: SendPlace = { kind: `here` };
const toContact = (contact: { readonly id: string; readonly name: string }): SendPlace => ({ kind: `contact`, id: contact.id, name: contact.name });
const toSandbox = (sandbox: { readonly id: string; readonly name: string }): SendPlace => ({ kind: `sandbox`, id: sandbox.id, name: sandbox.name });

const link = (): void => {
    const make = ask.link;
    closeSendTo();
    make?.();
};
const addContact = (): void => {
    closeSendTo();
    void router.push(here(page.contacts(undefined, { query: { add: `1` } })));
};
</script>

<template>
    <SendToFrame :anchor="ask.anchor" :header="t(`sendTo.title`)" @close="closeSendTo">
        <div class="flex flex-col gap-4" data-send-to>
            <div class="flex min-w-0 items-center gap-2 text-xs">
                <Icon :name="only ? iconForEntry(only.name, `file`) : `copy`" class="shrink-0 text-muted" />
                <span class="min-w-0 truncate text-content" v-tooltip.overflow="whatIsSent(ask.items)">{{ whatIsSent(ask.items) }}</span>
                <span v-if="size !== undefined" class="ml-auto shrink-0 text-2xs tabular-nums text-subtle">{{ formatBytes(size) }}</span>
            </div>
            <SearchBar
                v-if="long"
                v-model="typed"
                variant="field"
                clearable
                :placeholder="t(`ui.action.filter`)"
                :aria-label="t(`ui.action.filter`)"
            />
            <!-- The rows reach a little past their words on each side: inside the scroller, or it scrolls sideways too. -->
            <div class="-mx-3 flex max-h-96 flex-col gap-4 overflow-y-auto px-3 pointer-coarse:max-h-none">
                <RowGroup v-if="ask.here && canWrite && typed === ``" undivided>
                    <SendToRow :name="t(`sendTo.downloads`)" :sending="sendingTo(ask.items, HERE)" @press="send(HERE)" @open="go" @stop="stopSend">
                        <template #face><Icon name="download" class="text-muted" /></template>
                    </SendToRow>
                </RowGroup>
                <RowGroup v-if="ownShown.length > 0" :label="t(`sendTo.sandboxes`)" undivided>
                    <SendToRow
                        v-for="sandbox in ownShown"
                        :key="sandbox.id"
                        :name="sandbox.name"
                        :note="farSandboxNote(sandbox)"
                        :sending="sendingTo(ask.items, toSandbox(sandbox))"
                        @press="send(toSandbox(sandbox))"
                        @open="go"
                        @stop="stopSend"
                    >
                        <template #face><SandboxLogo :image="sandbox.image" :name="sandbox.name" :size="24" plated class="rounded-md" /></template>
                    </SendToRow>
                </RowGroup>
                <RowGroup v-if="peopleShown.length > 0" :label="t(`sendTo.contacts`)" undivided>
                    <SendToRow
                        v-for="contact in peopleShown"
                        :key="contact.id"
                        :name="contact.name"
                        writes
                        :writing="writing === contact.id"
                        :sending="sendingTo(ask.items, toContact(contact))"
                        @press="writing = writing === contact.id ? undefined : contact.id"
                        @send="(text) => ((writing = undefined), send(toContact(contact), text))"
                        @open="go"
                        @stop="stopSend"
                    >
                        <template #face><Avatar :size="24" :name="contact.name" v-bind="sandboxAvatar(contact.fingerprint, contact.id)" /></template>
                    </SendToRow>
                </RowGroup>
                <p v-if="long && ownShown.length === 0 && peopleShown.length === 0" class="text-xs text-muted">{{ t(`sendTo.noMatch`) }}</p>
                <EmptyState v-if="nothing" :title="t(`sendTo.none`)" class="!px-0 py-2">
                    <template v-if="!isGuest" #actions>
                        <Button tier="boring" size="small" :label="t(`sendTo.addContact`)" @click="addContact">
                            <template #icon><Icon name="plus" /></template>
                        </Button>
                    </template>
                </EmptyState>
            </div>
            <div v-if="ask.link" class="border-t border-line-subtle pt-2">
                <Button tier="quiet" size="small" :label="t(`sendTo.link`)" class="-ml-2" @click="link">
                    <template #icon><Icon name="link" /></template>
                </Button>
            </div>
        </div>
    </SendToFrame>
</template>
