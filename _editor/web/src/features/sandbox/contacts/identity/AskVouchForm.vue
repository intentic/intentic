<script setup lang="ts">
import { S2S_NOTE_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { Button, Notice, Picker, type PickerOption, ui, useKeptForm } from "@intentic/ui";
import { useVouch } from "../../../../models/contacts/messageWrites";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import ClaimsFields from "../../../../parts/contacts/ClaimsFields.vue";
import { ASK_VOUCH, type ClaimField, claimsFrom, fieldsFrom } from "../../../../models/contacts/attestations";
import { type S2sAttestationAskInput, useMessagesApi } from "../../../../models/contacts/messagesApi";
import { useContacts } from "../../../../models/contacts/useMessages";

// ASK A CONTACT TO VOUCH for this sandbox: one of its accepted contacts that is a sandbox as itself, the claims it is
// asked to vouch for, and a note on how it could check. The ask goes into that contact's thread; whatever comes back
// waits there for a person here to add to this identity.

const emit = defineEmits<{ done: []; cancel: [] }>();

const t = useT();
const api = useMessagesApi();
const { contacts } = useContacts();

const askable = computed(() => contacts.value.filter((contact) => contact.scope.kind === `sandbox` && contact.state === `accepted`));
const options = computed<readonly PickerOption<string>[]>(() => askable.value.map((contact) => ({ value: contact.id, label: contact.name, description: contact.address })));
interface AskWords {
    chosen?: string | undefined;
    fields: ClaimField[];
    note: string;
}
const { words, open, clear } = useKeptForm<AskWords>(ASK_VOUCH, () => ({ fields: fieldsFrom(), note: `` }));
open.value = true;
const chosen = computed(() => words.value.chosen);
const { send, sending, notice, sent } = useVouch(() => chosen.value, true);
const nameOf = (id: string): string => askable.value.find((contact) => contact.id === id)?.name ?? id;

const submit = async (): Promise<void> => {
    const contact = chosen.value;
    if (contact === undefined || sending.value) {
        return;
    }
    const ask: S2sAttestationAskInput = { contact, claims: claimsFrom(words.value.fields) };
    const said = words.value.note.trim();
    if (said !== ``) {
        ask.note = said;
    }
    // A form left meanwhile hears nothing below, and what it kept would come back to be sent again.
    const ended = await send(() => api.askVouch(ask), nameOf(contact));
    if (ended?.state === `done`) {
        clear();
    }
};
const cancel = (): void => {
    clear();
    emit(`cancel`);
};
// Sent from here, or by the form that stood here before and was left while it went out.
watch([chosen, sent], ([contact, done], [previous]) => {
    if (done && contact === previous) {
        clear();
        emit(`done`);
    }
});
</script>

<template>
    <p v-if="askable.length === 0" class="text-xs text-muted" data-ask-vouch>{{ t(`sandbox.contacts.attestations.noContacts`) }}</p>
    <form v-else class="flex flex-col gap-3" data-ask-vouch @submit.prevent="submit">
        <label class="flex items-center gap-3">
            <span class="w-28 shrink-0 text-xs text-muted">{{ t(`sandbox.contacts.attestations.contact`) }}</span>
            <Picker
                v-model="words.chosen"
                :disabled="sending"
                :options="options"
                variant="input"
                :aria-label="t(`sandbox.contacts.attestations.contact`)"
                :header="t(`sandbox.contacts.attestations.contact`)"
                :placeholder="t(`sandbox.contacts.attestations.pickContact`)"
                class="ui-field-sm w-56"
            />
        </label>
        <ClaimsFields v-model="words.fields" :disabled="sending" />
        <label class="flex flex-col gap-1">
            <span class="text-xs text-muted">{{ t(`sandbox.contacts.attestations.note`) }}</span>
            <textarea v-model="words.note" rows="2" :maxlength="S2S_NOTE_MAX" :disabled="sending" :class="ui.input({ size: `sm` }, `w-full resize-y`)" />
        </label>
        <Notice v-if="notice" :of="notice" />
        <div class="flex items-center justify-end gap-2">
            <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="sending" @click="cancel" />
            <Button tier="accent" type="submit" size="small" :label="t(`sandbox.contacts.attestations.send`)" :loading="sending" :disabled="sending || chosen === undefined">
                <template #icon><Icon name="send" /></template>
            </Button>
        </div>
    </form>
</template>
