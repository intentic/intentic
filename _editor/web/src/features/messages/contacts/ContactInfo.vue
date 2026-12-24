<script setup lang="ts">
import type { S2sContactNotice, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { Await, Button, ConfirmDialog, Notice, RowNote, StatusBadge, ui } from "@intentic/ui";
import { formatDate } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import Fingerprint from "../../../parts/messages/Fingerprint.vue";
import type { ChatPartner } from "../../../models/messages/conversations";
import { grantsLine } from "../../../models/messages/grantWords";
import { useContactWrite } from "../../../models/messages/contactWrites";
import { noticeTone, unseenNotices, withGrants } from "../../../models/messages/messagesView";
import { attestationsServed, useContacts } from "../../../models/messages/useMessages";
import GrantsEditor from "./GrantsEditor.vue";
import TheirFiles from "./TheirFiles.vue";
import VouchForm from "./VouchForm.vue";

// A CONTACT'S INFO, opened from its conversation's header as a chat app opens one: who it is and whom it speaks for, what
// is true of it now that asks for a look (a key that changed with no proof, held both ways until a person compares the new
// fingerprint and trusts it; the notices not yet read: a rotation, a recovery, a key vouched for only by DNS, a move, a
// removal), what it may do here (each grant changed where it is shown, a maintainer's) and what it lets this sandbox do
// there, with the files it shares and the copy of them kept here (TheirFiles.vue), the key pinned for it, a vouch for a
// sandbox speaking as itself (VouchForm.vue), and the two ways to end things: delete the history here, or remove the
// contact. A sender that is no contact (from before contacts, or removed) has only its history.

const props = defineProps<{
    partner: ChatPartner;
    /** The reader may change its grants, vouch for it and remove it: a maintainer, as the daemon floors them. */
    manages: boolean;
    /** Its threads here, which deleting the history takes off this sandbox. */
    threads: readonly S2sThreadSummary[];
}>();
const emit = defineEmits<{ close: [] }>();

const t = useT();
const { busy, notice, pending, changeGrants, trustKey, remove, clearHistory } = useContactWrite(() => props.partner.id);
const { loaded: contactsRead } = useContacts();
const contact = computed(() => {
    const held = props.partner.contact;
    const change = pending.value;
    return held === undefined || change === undefined ? held : { ...held, grants: withGrants(held.grants, change) };
});

const scopeWord = computed(() => {
    const scope = contact.value?.scope;
    return scope === undefined ? undefined : scope.kind === `person` ? t(`sandbox.messages.contacts.forPerson`, { person: scope.person }) : t(`sandbox.messages.contacts.asSandbox`);
});
const STATES = {
    "pending-out": { variant: `info`, label: () => t(`sandbox.messages.contacts.state.pendingOut`) },
    "key-changed": { variant: `danger`, label: () => t(`sandbox.messages.contacts.state.keyChanged`) },
} as const;
const state = computed(() => (contact.value?.state === `pending-out` || contact.value?.state === `key-changed` ? STATES[contact.value.state] : undefined));

const noticeText = (notice: S2sContactNotice): string => {
    const date = formatDate(notice.at);
    switch (notice.kind) {
        case `rotated`:
            return t(`sandbox.messages.notices.rotated`, { date });
        case `recovered`:
            return t(`sandbox.messages.notices.recovered`, { date });
        case `rekeyed-by-domain`:
            return t(`sandbox.messages.notices.rekeyedByDomain`, { date });
        case `moved`:
            return t(`sandbox.messages.notices.moved`, { date, from: notice.from ?? ``, to: notice.to ?? `` });
        case `removed`:
            return t(`sandbox.messages.notices.removed`, { date });
    }
};
const notices = computed(() => (contact.value === undefined ? [] : unseenNotices(contact.value)));

const trusting = ref(false);
const trust = async (): Promise<void> => {
    const fingerprint = contact.value?.pendingKey;
    if (fingerprint !== undefined && (await trustKey(fingerprint))?.state === `done`) {
        trusting.value = false;
    }
};

// Vouching is the sandbox speaking as itself, for a sandbox doing the same: the owner's or a maintainer's.
const vouchable = computed(() => props.manages && contact.value?.scope.kind === `sandbox` && contact.value.state === `accepted` && attestationsServed());
const vouching = ref(false);
// A person's own contact is theirs to remove; the sandbox's, a maintainer's.
const removable = computed(() => contact.value !== undefined && (props.manages || contact.value.scope.kind === `person`));

const removing = ref(false);
const clearing = ref(false);
const clear = async (): Promise<void> => {
    if ((await clearHistory(props.threads.map((thread) => thread.id)))?.state === `done`) {
        clearing.value = false;
    }
};
</script>

<template>
    <aside class="flex flex-col gap-5" :data-contact="partner.id">
        <!-- Its face and name are the conversation's header, right above: here, only what that header has no room for. -->
        <header class="flex items-start gap-3">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <h3 class="text-sm font-semibold text-content">{{ t(`sandbox.messages.chat.info`) }}</h3>
                <p v-if="contact" class="break-all text-xs text-muted">{{ contact.address }}</p>
                <p v-if="scopeWord" class="text-xs text-muted">{{ scopeWord }}</p>
                <StatusBadge
                    v-if="state"
                    class="mt-1 self-start"
                    :variant="state.variant"
                    :loud="state.variant === `danger`"
                    :label="state.label()"
                    size="xs"
                />
            </div>
            <button type="button" :class="ui.iconButton({ size: `sm` }, `shrink-0`)" :aria-label="t(`ui.action.close`)" @click="emit(`close`)">
                <Icon name="times" />
            </button>
        </header>

        <RowNote v-if="partner.gone" variant="empty">{{ t(`sandbox.messages.info.noContact`) }}</RowNote>
        <Await v-else-if="contact === undefined" :of="contactsRead" />
        <template v-else>
            <!-- A held key first: nothing goes either way until a person compares the new one and trusts it. -->
            <div v-if="contact.state === `key-changed`" class="flex flex-col gap-2" data-key-changed>
                <p class="text-xs text-danger">{{ t(`sandbox.messages.contacts.keyChanged`, { name: contact.name }) }}</p>
                <div v-if="contact.pendingKey" class="flex flex-col gap-1">
                    <span class="text-2xs text-subtle">{{ t(`sandbox.messages.contacts.newKey`) }}</span>
                    <Fingerprint :fingerprint="contact.pendingKey" />
                </div>
                <div>
                    <Button tier="accent" tone="danger" size="small" :label="t(`sandbox.messages.contacts.trustKey`)" :disabled="busy || !contact.pendingKey" @click="trusting = true">
                        <template #icon><Icon name="key" /></template>
                    </Button>
                </div>
            </div>
            <ul v-if="notices.length > 0" class="flex flex-col gap-1.5">
                <li
                    v-for="each in notices"
                    :key="`${each.kind}-${each.at}`"
                    class="flex items-start gap-2 text-xs"
                    :class="noticeTone(each) === `warning` ? `text-warning` : `text-muted`"
                    :data-notice="each.kind"
                >
                    <Icon :name="noticeTone(each) === `warning` ? `exclamation-triangle` : `key`" class="size-3 shrink-0" />
                    <span>{{ noticeText(each) }}</span>
                </li>
            </ul>

            <div class="flex flex-col gap-1.5">
                <span class="text-2xs text-subtle">{{ t(`sandbox.messages.contacts.mayHere`) }}</span>
                <GrantsEditor :grants="contact.grants" :personal="contact.scope.kind === `person`" :disabled="!manages || busy" @change="changeGrants" />
            </div>
            <div v-if="contact.theirGrants" class="flex flex-col gap-1">
                <span class="text-2xs text-subtle">{{ t(`sandbox.messages.info.theyLet`) }}</span>
                <p class="text-xs text-content">{{ grantsLine(contact.theirGrants) }}</p>
            </div>
            <TheirFiles v-if="contact.theirGrants?.files || contact.mirror" :files="contact.theirGrants?.files" :mirror="contact.mirror" />
            <div class="flex flex-col gap-1">
                <span class="text-2xs text-subtle">{{ t(`sandbox.messages.contacts.pinnedKey`) }}</span>
                <Fingerprint :fingerprint="contact.fingerprint" />
            </div>
            <VouchForm v-if="vouching" :contact="contact.id" :contact-name="contact.name" @done="vouching = false" @cancel="vouching = false" />
            <div v-else-if="vouchable">
                <Button :label="t(`sandbox.messages.attestations.vouch`)" size="small" tier="boring" :disabled="busy" @click="vouching = true">
                    <template #icon><Icon name="shield" /></template>
                </Button>
            </div>
        </template>

        <Notice v-if="notice" :of="notice" />
        <div class="flex flex-col items-start gap-1 border-t border-line-subtle pt-3">
            <Button v-if="threads.length > 0" :label="t(`sandbox.messages.info.clear`)" size="small" tier="quiet" tone="danger" :disabled="busy" data-clear-history @click="clearing = true">
                <template #icon><Icon name="trash" /></template>
            </Button>
            <Button v-if="removable" :label="t(`sandbox.messages.contacts.remove`)" size="small" tier="quiet" tone="danger" :disabled="busy" data-remove-contact @click="removing = true">
                <template #icon><Icon name="times" /></template>
            </Button>
        </div>

        <ConfirmDialog
            :open="trusting"
            :header="t(`sandbox.messages.contacts.trustAsk`, { name: partner.name })"
            :description="t(`sandbox.messages.contacts.trustWhat`)"
            :confirm-label="t(`sandbox.messages.contacts.trustKey`)"
            confirm-icon="key"
            tone="warning"
            :loading="busy"
            @confirm="trust"
            @cancel="trusting = false"
        >
            <Fingerprint v-if="contact?.pendingKey" :fingerprint="contact.pendingKey" size="lg" :copy="false" />
        </ConfirmDialog>
        <ConfirmDialog
            :open="removing"
            :header="t(`sandbox.messages.contacts.removeAsk`, { name: partner.name })"
            :description="t(`sandbox.messages.contacts.removeWhat`)"
            :confirm-label="t(`sandbox.messages.contacts.remove`)"
            confirm-icon="trash"
            destructive
            :loading="busy"
            @confirm="remove"
            @cancel="removing = false"
        />
        <ConfirmDialog
            :open="clearing"
            :header="t(`sandbox.messages.info.clearAsk`, { name: partner.name })"
            :description="t(`sandbox.messages.thread.deleteWhat`)"
            :confirm-label="t(`sandbox.messages.info.clear`)"
            confirm-icon="trash"
            destructive
            :loading="busy"
            @confirm="clear"
            @cancel="clearing = false"
        />
    </aside>
</template>
