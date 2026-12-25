<script setup lang="ts">
import { Notice, Row, RowGroup, RowNote, StatusBadge, ToggleSwitch } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { listingStateShown, listingStateWords } from "../../../../models/messages/directory";
import { listedOnServed } from "../../../../models/messages/listedOn";
import { useListedSwitch } from "./useListingPatch";
import DirectoryExplainer from "./DirectoryExplainer.vue";
import ListedOnRows from "./ListedOnRows.vue";

// WHETHER STRANGERS CAN FIND THIS SANDBOX (contract: schemas/s2s-directory.ts): one switch that lists its profile in the
// platform's directory, saved at the press, and a sentence saying what that means now. The state the switch cannot say
// (announcing, hidden, refused, nowhere to list) is a badge beside it, and what a refused announce was told a toned line
// under it. What the card says is the Profile's (ProfileCard); listed with no description, a line says so. Off by
// default; a maintainer's, as the daemon floors the route. The add-contact pane offers the same switch to a sandbox
// that is not listed (features/messages/contacts/ListingInvite.vue). Under it, the other platforms the card is announced
// to while listed, and the press that lists it on this app's platform too (ListedOnRows); on the page's Simple side only
// those with something to settle.

const t = useT();
const { view, busy, notice, listed, setListed } = useListedSwitch();
const state = computed(() => (view.value === undefined ? undefined : listingStateWords(view.value)));
const wordless = computed(() => view.value?.listing.listed === true && view.value.listing.description.trim() === ``);
</script>

<template>
    <RowGroup v-if="view && state" :label="t(`sandbox.messages.listing.title`)" data-setting="messages-directory" data-listing>
        <template #info>
            <DirectoryExplainer />
        </template>

        <Row as="label" :title="t(`sandbox.messages.listing.listed`)" :description="state.line" :data-listing-state="view.directory.state" data-listing-switch>
            <template v-if="listingStateShown(view.directory.state)" #meta>
                <StatusBadge
                    :variant="state.tone"
                    :icon="view.directory.state === `announcing` ? `spinner` : undefined"
                    :spin="view.directory.state === `announcing`"
                    :label="state.badge"
                    size="xs"
                    data-listing-badge
                />
            </template>
            <template #control>
                <ToggleSwitch :model-value="listed" :disabled="busy !== undefined" :aria-label="t(`sandbox.messages.listing.listed`)" @update:model-value="setListed" />
            </template>
        </Row>
        <RowNote v-if="state.problem" tone="danger" icon="exclamation-triangle" data-listing-problem>{{ state.problem }}</RowNote>
        <RowNote v-if="wordless" icon="info-circle" data-listing-wordless>{{ t(`sandbox.messages.listing.noDescription`) }}</RowNote>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
        <ListedOnRows v-if="listedOnServed()" :listed />
    </RowGroup>
</template>
