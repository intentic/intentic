<script setup lang="ts">
import type { S2sContactNotice, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Await, Button, ConfirmDialog, leftOpen, Notice, RowNote, StatusBadge, ui, useDevice } from "@intentic/ui";
import { formatDate, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import Fingerprint from "../../../parts/contacts/Fingerprint.vue";
import type { ChatPartner } from "../../../models/contacts/conversations";
import { vouchDraft } from "../../../models/contacts/attestations";
import { grantsLine } from "../../../models/contacts/grantWords";
import { useContactWrite } from "../../../models/contacts/contactWrites";
import { noticeTone, unseenNotices, withGrants } from "../../../models/contacts/contactsView";
import { partnerAvatar } from "../../../models/contacts/sandboxFace";
import { followsServed } from "../../../models/contacts/chats/follows";
import { attestationsServed, useContacts } from "../../../models/contacts/useMessages";
import FollowingChats from "../chats/FollowingChats.vue";
import GrantsEditor from "./GrantsEditor.vue";
import TheirFiles from "./TheirFiles.vue";
import VouchForm from "./VouchForm.vue";

// A CONTACT'S INFO, opened from its conversation's bar as a chat app opens one, the pane's full height: who it is in full,
// where the bar has room for a name alone (its address, whom it speaks for, when it was last heard from), what
// is true of it now that asks for a look (a key that changed with no proof, held both ways until a person compares the new
// fingerprint and trusts it; the notices not yet read: a rotation, a recovery, a key vouched for only by DNS, a move, a
// removal), what it may do here (each grant changed where it is shown, a maintainer's), the chats here that follow it, and what it lets this sandbox do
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
const { mobile } = useDevice();
const { busy, notice, pending, changeGrants, trustKey, remove, clearHistory } = useContactWrite(() => props.partner.id);
const { loaded: contactsRead } = useContacts();
const contact = computed(() => {
    const held = props.partner.contact;
    const change = pending.value;
    return held === undefined || change === undefined ? held : { ...held, grants: withGrants(held.grants, change) };
});

// Whom it speaks for, when that is a person rather than the sandbox itself, and when anything last came from it.
const standing = computed(() => {
    const { scope, lastSeenAt } = contact.value ?? {};
    return [
        ...(scope?.kind === `person` ? [t(`sandbox.contacts.contact.forPerson`, { person: scope.person })] : []),
        ...(lastSeenAt === undefined ? [] : [t(`sandbox.contacts.chat.heard`, { ago: timeAgo(lastSeenAt, { days: true }) })]),
    ].join(` · `);
});
const STATES = {
    "pending-out": { variant: `info`, label: () => t(`sandbox.contacts.contact.state.pendingOut`) },
    "key-changed": { variant: `danger`, label: () => t(`sandbox.contacts.contact.state.keyChanged`) },
} as const;
const state = computed(() => (contact.value?.state === `pending-out` || contact.value?.state === `key-changed` ? STATES[contact.value.state] : undefined));

const noticeText = (told: S2sContactNotice): string => {
    const date = formatDate(told.at);
    switch (told.kind) {
        case `rotated`:
            return t(`sandbox.contacts.notices.rotated`, { date });
        case `recovered`:
            return t(`sandbox.contacts.notices.recovered`, { date });
        case `rekeyed-by-domain`:
            return t(`sandbox.contacts.notices.rekeyedByDomain`, { date });
        case `moved`:
            return t(`sandbox.contacts.notices.moved`, { date, from: told.from ?? ``, to: told.to ?? `` });
        case `removed`:
            return t(`sandbox.contacts.notices.removed`, { date });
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
const vouching = ref(leftOpen(vouchDraft(props.partner.id)));
// A person's own contact is theirs to remove; the sandbox's, a maintainer's.
const removable = computed(() => contact.value !== undefined && (props.manages || contact.value.scope.kind === `person`));

const removing = ref(false);
// Asked and answered: the rest goes on by itself, and the page leaves the contact (ContactsView.vue).
const drop = (): void => {
    removing.value = false;
    void remove(props.partner.name);
};
const clearing = ref(false);
const clear = async (): Promise<void> => {
    if ((await clearHistory(props.threads.map((thread) => thread.id)))?.state === `done`) {
        clearing.value = false;
    }
};
</script>

<template>
    <!-- With no bar along its top it keeps the desktop window's buttons clear itself (`--window-band`, controlsReserve.ts). -->
    <aside class="flex min-h-0 flex-col pt-(--window-band)" data-window-band :data-contact="partner.id">
        <!-- Its close stands on the bar's line, in the corner Info was opened from. On a phone it is a screen over the
             conversation, and the way back to that stands where the conversation's own does. -->
        <header class="flex shrink-0 items-start pt-1 pr-2 pb-4 pl-(--ui-page-padding) @3xl:pl-4" :class="mobile ? `gap-2` : `gap-3`">
            <button v-if="mobile" type="button" :class="ui.iconButton({ size: `xl` }, `-ml-4`)" :aria-label="t(`ui.action.back`)" data-close-info @click="emit(`close`)">
                <Icon name="arrow-left" />
            </button>
            <Avatar :size="44" :name="partner.name" v-bind="partnerAvatar(partner)" class="mt-2" aria-hidden="true" />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5 pt-2">
                <h3 class="truncate text-sm font-semibold text-content" v-tooltip.bottom.overflow="partner.name">{{ partner.name }}</h3>
                <p v-if="contact" class="text-xs break-all text-muted" data-contact-address>{{ contact.address }}</p>
                <p v-if="standing" class="text-xs text-subtle" data-contact-standing>{{ standing }}</p>
                <StatusBadge
                    v-if="state"
                    class="mt-1 self-start"
                    :variant="state.variant"
                    :loud="state.variant === `danger`"
                    :label="state.label()"
                    size="xs"
                />
            </div>
            <button v-if="!mobile" type="button" :class="ui.iconButton({ size: `md` })" :aria-label="t(`ui.action.close`)" v-tooltip.bottom="t(`ui.action.close`)" data-close-info @click="emit(`close`)">
                <Icon name="times" />
            </button>
        </header>

        <!-- On a desktop its switches stop short of the bookmark on the window's edge (SideBookmark.vue), which takes no width. -->
        <div class="ui-softscroll flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-2 pb-(--ui-page-padding) pl-(--ui-page-padding) md:pr-9 @3xl:pl-4">
            <RowNote v-if="partner.gone" variant="empty">{{ t(`sandbox.contacts.info.noContact`) }}</RowNote>
            <Await v-else-if="contact === undefined" :of="contactsRead" />
            <template v-else>
                <!-- A held key first: nothing goes either way until a person compares the new one and trusts it. -->
                <div v-if="contact.state === `key-changed`" class="flex flex-col gap-2" data-key-changed>
                    <p class="text-xs text-danger">{{ t(`sandbox.contacts.contact.keyChanged`, { name: contact.name }) }}</p>
                    <div v-if="contact.pendingKey" class="flex flex-col gap-1">
                        <span class="text-2xs text-subtle">{{ t(`sandbox.contacts.contact.newKey`) }}</span>
                        <Fingerprint :fingerprint="contact.pendingKey" />
                    </div>
                    <div>
                        <Button tier="accent" tone="danger" size="small" :label="t(`sandbox.contacts.contact.trustKey`)" :disabled="busy || !contact.pendingKey" @click="trusting = true">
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
                    <span class="text-2xs text-subtle">{{ t(`sandbox.contacts.contact.mayHere`) }}</span>
                    <GrantsEditor :grants="contact.grants" :personal="contact.scope.kind === `person`" :paired="contact.origin === `paired`" :disabled="!manages || busy" @change="changeGrants" />
                </div>
                <div v-if="followsServed() && contact.state === `accepted`" class="flex flex-col gap-1.5">
                    <span class="text-2xs text-subtle">{{ t(`sandbox.contacts.follows.title`) }}</span>
                    <FollowingChats :partner="{ ...partner, contact }" :threads="threads" />
                </div>
                <div v-if="contact.theirGrants" class="flex flex-col gap-1">
                    <span class="text-2xs text-subtle">{{ t(`sandbox.contacts.info.theyLet`) }}</span>
                    <p class="text-xs text-content">{{ grantsLine(contact.theirGrants) }}</p>
                </div>
                <TheirFiles v-if="contact.theirGrants?.files || contact.mirror" :files="contact.theirGrants?.files" :mirror="contact.mirror" />
                <div class="flex flex-col gap-1">
                    <span class="text-2xs text-subtle">{{ t(`sandbox.contacts.contact.pinnedKey`) }}</span>
                    <Fingerprint :fingerprint="contact.fingerprint" />
                </div>
                <VouchForm v-if="vouching" :contact="contact.id" :contact-name="contact.name" @done="vouching = false" @cancel="vouching = false" />
                <div v-else-if="vouchable">
                    <Button :label="t(`sandbox.contacts.attestations.vouch`)" size="small" tier="boring" :disabled="busy" @click="vouching = true">
                        <template #icon><Icon name="shield" /></template>
                    </Button>
                </div>
            </template>

            <Notice v-if="notice" :of="notice" />
            <div class="flex flex-col items-start gap-1 border-t border-line-subtle pt-3">
                <Button v-if="threads.length > 0" :label="t(`sandbox.contacts.info.clear`)" size="small" tier="quiet" tone="danger" :disabled="busy" data-clear-history @click="clearing = true">
                    <template #icon><Icon name="trash" /></template>
                </Button>
                <Button v-if="removable" :label="t(`sandbox.contacts.contact.remove`)" size="small" tier="quiet" tone="danger" :disabled="busy" data-remove-contact @click="removing = true">
                    <template #icon><Icon name="times" /></template>
                </Button>
            </div>
        </div>

        <ConfirmDialog
            :open="trusting"
            :header="t(`sandbox.contacts.contact.trustAsk`, { name: partner.name })"
            :description="t(`sandbox.contacts.contact.trustWhat`)"
            :confirm-label="t(`sandbox.contacts.contact.trustKey`)"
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
            :header="t(`sandbox.contacts.contact.removeAsk`, { name: partner.name })"
            :description="t(`sandbox.contacts.contact.removeWhat`)"
            :confirm-label="t(`sandbox.contacts.contact.remove`)"
            confirm-icon="trash"
            destructive
            :confirm-disabled="busy"
            @confirm="drop"
            @cancel="removing = false"
        />
        <ConfirmDialog
            :open="clearing"
            :header="t(`sandbox.contacts.info.clearAsk`, { name: partner.name })"
            :description="t(`sandbox.contacts.thread.deleteWhat`)"
            :confirm-label="t(`sandbox.contacts.info.clear`)"
            confirm-icon="trash"
            destructive
            :loading="busy"
            @confirm="clear"
            @cancel="clearing = false"
        />
    </aside>
</template>
