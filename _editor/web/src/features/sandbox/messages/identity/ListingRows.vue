<script setup lang="ts">
import { S2S_CARD_DESCRIPTION_MAX, S2S_CARD_KEYWORDS_MAX, S2S_CARD_OFFERS, type S2sCardOffer, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, InfoHint, Notice, Row, RowGroup, RowNote, StatusBadge, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import Checkbox from "primevue/checkbox";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref, watch } from "vue";
import { identityHue } from "../../../../lib/identityHue";
import { S2S_LISTING } from "../../../../lib/queryKeys";
import DirectoryCardBody from "../../../../parts/messages/DirectoryCardBody.vue";
import GrantFace from "../../../../parts/messages/GrantFace.vue";
import { draftChanged, draftOf, draftProblem, type ListingDraft, listingOf, listingStateWords, useListing, wordsOf } from "../../../../models/messages/directory";
import { grantLabel } from "../../../../models/messages/grantWords";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { useIdentityWrite } from "./useIdentityWrite";

// THE DIRECTORY LISTING (contract: schemas/s2s-directory.ts): whether this sandbox is listed in the platform's directory,
// where anyone with a sandbox can find it, and what its card says. The name and the address are the identity's own, so
// they are shown, not edited; the description, keywords, languages and what it may grant a stranger are the owner's
// words. The card is signed whole, so the fields save together with the switch. Where the listing stands with the
// directory heads the section in words, and a preview shows the card as a search will. Off by default; a maintainer's,
// as the daemon floors the route and the Identity section is gated.

const props = defineProps<{ document: SandboxIdentity }>();

const t = useT();
const api = useMessagesApi();
const { view } = useListing(true);
const { busy, notice, run } = useIdentityWrite();

const draft = ref<ListingDraft>({ listed: false, description: ``, keywords: ``, languages: ``, offers: [`message`] });
// The draft follows what is saved until the person changes something, and again after each save.
watch(
    () => view.value?.listing,
    (listing) => {
        if (listing !== undefined && (busy.value === undefined || busy.value === `save`)) {
            draft.value = draftOf(listing);
        }
    },
    { immediate: true },
);
const changed = computed(() => view.value !== undefined && draftChanged(draft.value, view.value.listing));
const problem = computed(() => draftProblem(draft.value));
const state = computed(() => (view.value === undefined ? undefined : listingStateWords(view.value)));
const stateRowTone = computed(() => {
    const tone = state.value?.tone;
    return tone === `danger` || tone === `warning` ? tone : `default`;
});

const save = async (): Promise<void> => {
    if (problem.value === undefined) {
        await run(`save`, () => api.saveListing(listingOf(draft.value)), t(`sandbox.messages.listing.saveFailed`), S2S_LISTING);
    }
};
const discard = (): void => {
    if (view.value !== undefined) {
        draft.value = draftOf(view.value.listing);
    }
};
const toggleOffer = (offer: S2sCardOffer): void => {
    const on = draft.value.offers.includes(offer);
    draft.value.offers = on ? draft.value.offers.filter((each) => each !== offer) : [...draft.value.offers, offer];
};

// The card as a search shows it: the signed one's name and address while there is one, else the identity's, with the
// words being written.
const preview = computed(() => {
    const listing = listingOf(draft.value);
    return {
        name: view.value?.card?.name ?? props.document.name ?? props.document.host,
        address: view.value?.card?.address ?? props.document.host,
        ...listing,
    };
});
const left = computed(() => S2S_CARD_DESCRIPTION_MAX - draft.value.description.length);
const keywordCount = computed(() => wordsOf(draft.value.keywords).length);
</script>

<template>
    <RowGroup v-if="view && state" :label="t(`sandbox.messages.listing.title`)" data-listing>
        <template #info>
            <InfoHint :label="t(`sandbox.messages.listing.about`)">
                <span class="block text-xs text-content">{{ t(`sandbox.messages.listing.aboutBody`) }}</span>
            </InfoHint>
        </template>

        <Row as="label" icon="book" :title="t(`sandbox.messages.listing.listed`)" :description="t(`sandbox.messages.listing.what`)" data-listing-switch>
            <template #meta>
                <StatusBadge :variant="state.tone" :label="state.badge" size="xs" dot :data-listing-state="view.directory.state" />
            </template>
            <template #control>
                <ToggleSwitch v-model="draft.listed" :disabled="busy !== undefined" :aria-label="t(`sandbox.messages.listing.listed`)" />
            </template>
        </Row>
        <RowNote v-if="state.line" :tone="stateRowTone" :icon="stateRowTone === `default` ? undefined : `exclamation-triangle`" data-listing-line>{{ state.line }}</RowNote>

        <RowNote v-if="draft.listed" variant="block" data-listing-form>
            <form class="flex flex-col gap-4" @submit.prevent="save">
                <label class="flex flex-col gap-1">
                    <span class="flex items-baseline justify-between gap-2 text-xs text-muted">
                        {{ t(`sandbox.messages.listing.description`) }}
                        <span v-if="left < 100" class="tabular-nums text-subtle">{{ t(`sandbox.messages.add.left`, { count: left }, left) }}</span>
                    </span>
                    <textarea
                        v-model="draft.description"
                        rows="3"
                        :maxlength="S2S_CARD_DESCRIPTION_MAX"
                        :placeholder="t(`sandbox.messages.listing.descriptionPlaceholder`)"
                        :disabled="busy !== undefined"
                        :class="ui.input({ size: `sm` }, `w-full resize-y`)"
                        data-listing-description
                    />
                </label>
                <div class="grid gap-4 sm:grid-cols-2">
                    <label class="flex flex-col gap-1">
                        <span class="flex items-baseline justify-between gap-2 text-xs text-muted">
                            {{ t(`sandbox.messages.listing.keywords`) }}
                            <span class="tabular-nums text-subtle">{{ keywordCount }}/{{ S2S_CARD_KEYWORDS_MAX }}</span>
                        </span>
                        <input
                            v-model="draft.keywords"
                            type="text"
                            autocomplete="off"
                            :placeholder="t(`sandbox.messages.listing.keywordsPlaceholder`)"
                            :disabled="busy !== undefined"
                            :class="ui.input({ size: `sm` }, `w-full`)"
                            data-listing-keywords
                        />
                    </label>
                    <label class="flex flex-col gap-1">
                        <span class="text-xs text-muted">{{ t(`sandbox.messages.listing.languages`) }}</span>
                        <input
                            v-model="draft.languages"
                            type="text"
                            autocomplete="off"
                            spellcheck="false"
                            :placeholder="t(`sandbox.messages.listing.languagesPlaceholder`)"
                            :disabled="busy !== undefined"
                            :class="ui.input({ size: `sm` }, `w-full font-mono`)"
                            data-listing-languages
                        />
                    </label>
                </div>
                <!-- Each grant on offer says what it reaches and what it costs on the page itself, so the choice is made
                     reading, not hovering four chips in turn. The whole line is the press target. -->
                <fieldset class="flex flex-col">
                    <legend class="mb-1 text-xs text-muted">{{ t(`sandbox.messages.listing.offers`) }}</legend>
                    <div class="-mx-2 flex flex-col">
                        <label
                            v-for="offer in S2S_CARD_OFFERS"
                            :key="offer"
                            class="flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors"
                            :class="busy === undefined ? `cursor-pointer hover:bg-overlay` : `cursor-default`"
                            :data-listing-offer="offer"
                        >
                            <GrantFace :kind="offer" :on="draft.offers.includes(offer)" class="flex-1" />
                            <Checkbox
                                :model-value="draft.offers.includes(offer)"
                                :binary="true"
                                size="small"
                                :disabled="busy !== undefined"
                                :aria-label="grantLabel(offer).label"
                                @update:model-value="toggleOffer(offer)"
                            />
                        </label>
                    </div>
                </fieldset>

                <div class="flex flex-col gap-1.5" data-listing-preview>
                    <span class="text-xs text-muted">{{ t(`sandbox.messages.listing.preview`) }}</span>
                    <div class="flex items-start gap-3 rounded-lg bg-canvas p-3">
                        <Avatar :size="32" :name="preview.name" :hue="identityHue(preview.address)" />
                        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                            <div class="flex min-w-0 flex-col">
                                <span class="truncate text-sm font-medium text-content">{{ preview.name }}</span>
                                <span class="truncate font-mono text-xs text-muted">{{ preview.address }}</span>
                            </div>
                            <DirectoryCardBody :description="preview.description" :keywords="preview.keywords" :languages="preview.languages" :offers="preview.offers" />
                        </div>
                    </div>
                </div>
            </form>
        </RowNote>

        <RowNote v-if="changed" variant="block" data-listing-save>
            <div class="flex flex-wrap items-center justify-end gap-2">
                <span v-if="problem" class="mr-auto text-xs text-danger" data-listing-problem>{{ problem }}</span>
                <Button :label="t(`ui.action.cancel`)" size="small" tier="quiet" :disabled="busy !== undefined" @click="discard" />
                <Button
                    :label="t(`sandbox.messages.listing.save`)"
                    size="small"
                    tier="accent"
                    :loading="busy === `save`"
                    :disabled="busy !== undefined || problem !== undefined"
                    data-listing-save-button
                    @click="save"
                />
            </div>
        </RowNote>
        <RowNote v-if="notice" variant="block"><Notice :of="notice" /></RowNote>
    </RowGroup>
</template>
