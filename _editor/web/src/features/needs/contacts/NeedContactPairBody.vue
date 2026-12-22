<!-- A contact-pair need's own answer: one of the reader's own sandboxes, picked on the card with what this sandbox may do
     there (ContactPairing.vue). This editor, signed in to both, makes each the other's contact, then answers the need with
     the contact it made. A maintainer's, as the daemon floors it; anyone else reads whom it waits on. -->
<script setup lang="ts">
import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import type { ContactPairNeed } from "@intentic/sandbox-contract/schemas/s2s";
import { Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useTier } from "../../../client/sandbox/useTier";
import { type PairContactAsk, pairContact, useContactPairingApi } from "../../../components/contactPairing";
import { contactsChanged } from "../../../models/messages/useMessages";
import { useNeeds } from "../../../models/needs/useNeeds";
import { useNeedAnswer } from "../needAnswer";
import ContactPairing from "./ContactPairing.vue";

const t = useT();

const props = defineProps<{ need: Need; subject: ContactPairNeed }>();

const needs = useNeeds();
const contacts = useContactPairingApi();
const { canShip } = useTier();
const { busy, notice, answer } = useNeedAnswer(() => props.need);

const pair = async (ask: PairContactAsk): Promise<void> => {
    const id = props.need.id;
    await answer({
        failed: t(`needs.contactPairing.couldntPair`, { name: ask.far.name }),
        task: async () => {
            const made = await pairContact(contacts, ask, true, { tooOld: t(`needs.contactPairing.tooOld`, { name: ask.far.name }) });
            await contactsChanged();
            await needs.answer.mutateAsync({ id, answer: { kind: `approve`, contact: made.id } });
        },
    });
};
</script>

<template>
    <div class="chat-card-body flex flex-col gap-2">
        <template v-if="need.status === `open`">
            <ContactPairing v-if="canShip" :prefer="subject.sandbox" :busy="busy" @pair="pair"><slot name="decline" /></ContactPairing>
            <div v-else class="flex flex-wrap items-center gap-2">
                <span class="text-2xs text-subtle" data-contact-waits>{{ t(`needs.contact.maintainerOnly`) }}</span>
                <slot name="decline" />
            </div>
        </template>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
