<script setup lang="ts">
import { S2S_NOTE_MAX, type S2sClaims } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, Notice, ui, useKeptForm } from "@intentic/ui";
import { useVouch } from "../../../models/contacts/messageWrites";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import ClaimsFields from "../../../parts/contacts/ClaimsFields.vue";
import { claimsFrom, defaultUntilDate, earliestUntilDate, fieldsFrom, latestUntilDate, validUntilOf, vouchDraft } from "../../../models/contacts/attestations";
import { type S2sAttestationIssueInput, useMessagesApi } from "../../../models/contacts/messagesApi";
import VouchExplainer from "./VouchExplainer.vue";

// VOUCH FOR A CONTACT: what this sandbox checked about it, signed now with this sandbox's key for the key the contact is
// pinned under, valid until the date picked (a year at most), and sent to it, where a person there may add it to their
// sandbox's identity. Opened from a contact, or from its request in a thread, whose claims it starts from and which it
// answers in the same thread. Nothing is signed until Sign and send is pressed.

const props = defineProps<{
    contact: string;
    contactName: string;
    /** The claims a request asked for, to start from. */
    claims?: S2sClaims;
    /** The request it answers. */
    replyTo?: string;
}>();
const emit = defineEmits<{ done: []; cancel: [] }>();

const t = useT();
const api = useMessagesApi();

const now = Date.now();
const { words, open, clear } = useKeptForm(vouchDraft(props.contact, props.replyTo), () => ({
    fields: fieldsFrom(props.claims),
    until: defaultUntilDate(now),
    note: ``,
}));
open.value = true;
const { send, sending, notice, sent } = useVouch(() => props.contact, false);
const validUntil = computed(() => validUntilOf(words.value.until, Date.now()));

const submit = async (): Promise<void> => {
    const lapses = validUntil.value;
    if (lapses === undefined || sending.value) {
        return;
    }
    const issue: S2sAttestationIssueInput = { contact: props.contact, claims: claimsFrom(words.value.fields), validUntil: lapses };
    const said = words.value.note.trim();
    if (said !== ``) {
        issue.note = said;
    }
    if (props.replyTo !== undefined) {
        issue.replyTo = props.replyTo;
    }
    // A form left meanwhile hears nothing below, and what it kept would come back to be signed and sent again.
    const ended = await send(() => api.issueVouch(issue), props.contactName);
    if (ended?.state === `done`) {
        clear();
    }
};
const cancel = (): void => {
    clear();
    emit(`cancel`);
};
// Sent from here, or by the form that stood here before and was left while it went out.
watch(sent, (done) => {
    if (done) {
        clear();
        emit(`done`);
    }
});
</script>

<template>
    <form class="flex flex-col gap-3" data-vouch-form @submit.prevent="submit">
        <div class="flex flex-col gap-1.5">
            <span class="flex items-center gap-1 text-xs text-muted">
                {{ t(`sandbox.contacts.attestations.claims`) }}
                <VouchExplainer />
            </span>
            <ClaimsFields v-model="words.fields" :disabled="sending" />
        </div>
        <label class="flex items-center gap-3">
            <span class="w-28 shrink-0 text-xs text-muted">{{ t(`sandbox.contacts.attestations.validUntil`) }}</span>
            <input v-model="words.until" type="date" required :min="earliestUntilDate(now)" :max="latestUntilDate(now)" :disabled="sending" :class="ui.input({ size: `sm` }, `w-56`)" />
        </label>
        <label class="flex flex-col gap-1">
            <span class="text-xs text-muted">{{ t(`sandbox.contacts.attestations.note`) }}</span>
            <textarea v-model="words.note" rows="2" :maxlength="S2S_NOTE_MAX" :disabled="sending" :class="ui.input({ size: `sm` }, `w-full resize-y`)" />
        </label>
        <Notice v-if="notice" :of="notice" />
        <div class="flex items-center justify-end gap-2">
            <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="sending" @click="cancel" />
            <Button tier="accent" type="submit" size="small" :label="t(`sandbox.contacts.attestations.sign`)" :loading="sending" :disabled="sending || validUntil === undefined">
                <template #icon><Icon name="send" /></template>
            </Button>
        </div>
    </form>
</template>
