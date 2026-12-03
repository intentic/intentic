<script setup lang="ts">
import { InfoHint, Notice, Row, RowGroup, RowNote, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref } from "vue";
import { listingStateShown, listingStateWords } from "../../../../models/messages/directory";
import { useListingPatch } from "./useListingPatch";

// WHETHER STRANGERS CAN FIND THIS SANDBOX (contract: schemas/s2s-directory.ts): one switch that lists its profile in the
// platform's directory, saved at the press, and a sentence saying what that means now. The state the switch cannot say
// (announcing, hidden, refused, nowhere to list) is a badge beside it, and what a refused announce was told a toned line
// under it. What the card says is the Profile's (ProfileCard); listed with no description, a line says so. Off by
// default; a maintainer's, as the daemon floors the route.

const t = useT();
const { view, busy, notice, save } = useListingPatch();
const state = computed(() => (view.value === undefined ? undefined : listingStateWords(view.value)));

// The switch moves at the press and stays there while the save is in flight, then shows what the daemon answered.
const pending = ref<boolean>();
const listed = computed(() => pending.value ?? view.value?.listing.listed ?? false);
const setListed = async (on: boolean): Promise<void> => {
    if (busy.value !== undefined) {
        return;
    }
    pending.value = on;
    await save(
        `listed`,
        (draft) => {
            draft.listed = on;
        },
        t(`sandbox.messages.listing.saveFailed`),
    );
    pending.value = undefined;
};
const wordless = computed(() => view.value?.listing.listed === true && view.value.listing.description.trim() === ``);
</script>

<template>
    <RowGroup v-if="view && state" :label="t(`sandbox.messages.listing.title`)" data-listing>
        <template #info>
            <InfoHint :label="t(`sandbox.messages.listing.about`)">
                <span class="block text-xs text-content">{{ t(`sandbox.messages.listing.aboutBody`) }}</span>
            </InfoHint>
        </template>

        <Row as="label" :title="t(`sandbox.messages.listing.listed`)" :description="state.line" :data-listing-state="view.directory.state" data-listing-switch>
            <template v-if="listingStateShown(view.directory.state)" #meta>
                <StatusBadge :variant="state.tone" :label="state.badge" size="xs" dot data-listing-badge />
            </template>
            <template #control>
                <ToggleSwitch :model-value="listed" :disabled="busy !== undefined" :aria-label="t(`sandbox.messages.listing.listed`)" @update:model-value="setListed" />
            </template>
        </Row>
        <RowNote v-if="state.problem" tone="danger" icon="exclamation-triangle" data-listing-problem>{{ state.problem }}</RowNote>
        <RowNote v-if="wordless" icon="info-circle" data-listing-wordless>{{ t(`sandbox.messages.listing.noDescription`) }}</RowNote>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
