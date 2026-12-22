<script setup lang="ts">
import { Notice, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { listingStateShown, listingStateWords } from "../../../models/messages/directory";
import { sandboxSectionPath } from "../../../models/sandbox/sandboxNav";
import { useListedSwitch } from "../../sandbox/messages/identity/useListingPatch";

// AN INVITATION TO BE FOUND, under whom the directory shows in the add-contact pane (AddContact.vue): a sandbox that is not
// listed is offered the switch Settings ▸ Messages has (DirectoryListing), here where the reader has just seen who else
// is. Pressed here, the row stays to say where the announce stands rather than leaving with the press;
// listed with no description, a line says searchers see none and links to the Profile where it is written. Listed with
// words, nothing: the sandbox is among the cards already. A maintainer's, as the daemon answers the listing only to one.

const t = useT();
const { view, busy, notice, listed, setListed } = useListedSwitch();
const state = computed(() => (view.value === undefined ? undefined : listingStateWords(view.value)));

const pressed = ref(false);
const shown = computed(() => view.value !== undefined && view.value.directory.state !== `no-platform` && (!view.value.listing.listed || pressed.value));
const wordless = computed(() => view.value?.listing.listed === true && view.value.listing.description.trim() === ``);
const press = async (on: boolean): Promise<void> => {
    pressed.value = true;
    await setListed(on);
};
const profile = computed(() => sandboxSectionPath(`messages`));
</script>

<template>
    <RowGroup v-if="shown || wordless || notice">
        <template v-if="view && state && shown">
            <Row
                as="label"
                :title="t(`sandbox.messages.listing.invite.title`)"
                :description="listed ? state.line : t(`sandbox.messages.listing.invite.line`)"
                :data-listing-state="view.directory.state"
                data-listing-invite
            >
                <template v-if="listingStateShown(view.directory.state)" #meta>
                    <StatusBadge :variant="state.tone" :label="state.badge" size="xs" />
                </template>
                <template #control>
                    <ToggleSwitch :model-value="listed" :disabled="busy !== undefined" :aria-label="t(`sandbox.messages.listing.listed`)" @update:model-value="press" />
                </template>
            </Row>
            <RowNote v-if="state.problem" tone="danger" icon="exclamation-triangle">{{ state.problem }}</RowNote>
        </template>
        <RowNote v-if="wordless" icon="info-circle" data-listing-wordless>
            {{ t(`sandbox.messages.listing.invite.noDescription`) }}
            <RouterLink :to="profile" class="text-link hover:underline">{{ t(`sandbox.messages.listing.invite.describe`) }}</RouterLink>
        </RowNote>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
