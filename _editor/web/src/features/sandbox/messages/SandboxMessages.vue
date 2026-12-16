<script setup lang="ts">
import { Await, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useTier } from "../../../client/sandbox/useTier";
import { listingServed } from "../../../models/messages/directory";
import { attestationsServed, messagesServed, useMe } from "../../../models/messages/useMessages";
import BlockedContacts from "./BlockedContacts.vue";
import MessagesOutline from "./MessagesOutline.vue";
import AttestationRows from "./identity/AttestationRows.vue";
import DirectoryListing from "./identity/DirectoryListing.vue";
import DomainRows from "./identity/DomainRows.vue";
import ProfileCard from "./identity/ProfileCard.vue";
import SecurityRows from "./identity/SecurityRows.vue";

// SETTINGS ▸ MESSAGES: how other sandboxes see and reach this one, a maintainer's, in the order a reader asks: what
// others see of it (its Profile: face, name, the address to share and its card's words, each changed where it is read),
// whether strangers can find it (the Directory switch), the own domains it may be addressed by, who vouches for it,
// then the keys under all of it (Security), and the sandboxes it blocked. The conversations and the contacts are the
// Messages page on the rail since 2026-11-30, a messenger rather than a form, which the Profile links to; an address
// from before that names the inbox or a contact is sent there (router/pageRoutes.ts).

const t = useT();
const { canShip } = useTier();
const { me, loaded } = useMe(canShip);
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowNote v-if="!messagesServed()" variant="empty">{{ t(`sandbox.messages.tooOld`) }}</RowNote>
        <template v-else>
            <Await :of="loaded" imprint="sandbox.messages">
                <template #fallback><MessagesOutline /></template>
                <div v-if="me" class="flex flex-col gap-6">
                    <ProfileCard :document="me.document" />
                    <DirectoryListing v-if="listingServed()" />
                    <DomainRows :domains="me.domains" />
                    <AttestationRows v-if="attestationsServed()" />
                    <SecurityRows :me="me" />
                </div>
            </Await>
            <BlockedContacts />
        </template>
    </div>
</template>
