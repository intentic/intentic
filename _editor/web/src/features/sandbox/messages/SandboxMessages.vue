<script setup lang="ts">
import { Await } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useTier } from "../../../client/sandbox/useTier";
import { listingServed } from "../../../models/messages/directory";
import { attestationsServed, useMe } from "../../../models/messages/useMessages";
import DetailSwitch from "../../../parts/sandbox/DetailSwitch.vue";
import { usePageDetail } from "../../../parts/sandbox/pageDetail";
import BlockedContacts from "./BlockedContacts.vue";
import MessagesOutline from "./MessagesOutline.vue";
import MessagesOwed from "./MessagesOwed.vue";
import { MESSAGES_ADVANCED, MESSAGES_PAGE } from "./messagesLevel";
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
//
// One Simple | Advanced switch for the page (parts/sandbox/pageDetail.ts): Simple is what a person decides about being
// known: the card's face, address and description, whose sandbox it is, whether strangers find it, and whoever is
// blocked. Advanced adds, in place, what tunes a search (keywords, languages, what it is open to), the other platforms,
// domains, vouches and keys. What asks the reader for a step is on Simple too, as one line that opens Advanced there
// (MessagesOwed.vue) or as the platform's own row (ListedOnRows.vue).

const t = useT();
const { canShip } = useTier();
const { me, loaded } = useMe(canShip);
const detail = usePageDetail(MESSAGES_PAGE, () => t(`sandbox.sandboxNav.messages`), MESSAGES_ADVANCED);
const { advanced, level } = detail;
</script>

<template>
    <div class="flex flex-col gap-6">
        <!-- The page's switch, where no hub draws it beside the title. -->
        <div v-if="!detail.hosted" class="flex justify-end">
            <DetailSwitch v-model="level" page :label="t(`sandbox.sandboxNav.messages`)" />
        </div>
        <Await :of="loaded" :imprint="advanced ? `sandbox.messages.advanced` : `sandbox.messages`">
            <template #fallback><MessagesOutline /></template>
            <div v-if="me" class="flex flex-col gap-6">
                <ProfileCard :document="me.document" />
                <DirectoryListing v-if="listingServed()" />
                <template v-if="advanced">
                    <DomainRows :domains="me.domains" />
                    <AttestationRows v-if="attestationsServed()" />
                    <SecurityRows :me="me" />
                </template>
                <MessagesOwed v-else :domains="me.domains" />
            </div>
        </Await>
        <BlockedContacts />
    </div>
</template>
