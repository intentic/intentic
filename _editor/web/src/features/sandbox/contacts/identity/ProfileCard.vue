<script setup lang="ts">
import { S2S_CARD_DESCRIPTION_MAX, S2S_CARD_KEYWORDS_MAX, S2S_CARD_OFFERS, type S2sCardOffer, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import { Avatar, Button, Checkbox, CopyButton, Notice, Row, RowGroup, RowNote, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { sandboxFace } from "../../../../models/contacts/sandboxFace";
import GrantFace from "../../../../parts/contacts/GrantFace.vue";
import { draftChanged, draftProblem, type ListingDraft, languageName, listingServed, wordsOf } from "../../../../models/contacts/directory";
import { grantLabel } from "../../../../models/contacts/grantWords";
import { contactsPath } from "../../../../models/sandbox/sandboxNav";
import { usePageAdvanced } from "../../../../parts/sandbox/pageDetail";
import ProfileField from "./ProfileField.vue";
import { useListingPatch } from "./useListingPatch";
import ProfileExplainer from "./ProfileExplainer.vue";
import HintLanes from "../../../../components/hint/HintLanes.vue";

// THIS SANDBOX'S PROFILE, what another one sees of it: its face, its name and the address a contact adds, copied in one
// press, then its card's words (what it is for, the keywords and languages it is found by, what it is open to from a
// stranger), each a value pressed to change it where it is read and saved on its own, and whether it is one person's own,
// which is where a search shows it: among people, or among projects and services. The name and the address are the
// identity's; the words are the directory listing's, kept while unlisted, so they are written here whether or not the
// sandbox is listed, and the switch that lists them is the Directory section's (DirectoryListing). On the page's Simple side
// the only word is what it is for; Advanced adds, under it, the ones that tune a search.

const props = defineProps<{ document: SandboxIdentity }>();

const t = useT();
const advanced = usePageAdvanced();
const { listing, busy, notice, dismiss, draft: savedDraft, save } = useListingPatch(`profile`);

const name = computed(() => props.document.name ?? props.document.host);
// The address a search shows and a contact adds: the first own domain the document lists, as the card names it, else the host.
const address = computed(() => props.document.domains[0] ?? props.document.host);

type Field = `description` | `keywords` | `languages` | `offers`;
const editing = ref<Field>();
const draft = ref<ListingDraft>();
const opener = (field: Field) => ({
    open: editing.value === field,
    "onUpdate:open": (open: boolean): void => {
        if (open) {
            draft.value = savedDraft();
            dismiss();
            editing.value = field;
        } else if (editing.value === field) {
            // Its refusal goes with its panel.
            dismiss();
            editing.value = undefined;
        }
    },
});
const problem = computed(() => (draft.value === undefined ? undefined : draftProblem(draft.value)));
const changed = computed(() => draft.value !== undefined && listing.value !== undefined && draftChanged(draft.value, listing.value));
const canSave = computed(() => busy.value === undefined && problem.value === undefined && changed.value);
const keep = async (field: Field): Promise<void> => {
    const written = draft.value;
    if (written !== undefined && (await save(field, (saved) => Object.assign(saved, { [field]: written[field] }), t(`sandbox.contacts.listing.saveFailed`)))) {
        editing.value = undefined;
    }
};

// Its group in the directory, held at the press while the save is in flight.
const personal = computed(() => busy.value === `mark` || (busy.value !== `unmark` && listing.value?.personal === true));
const setPersonal = (on: boolean): void => {
    void save(on ? `mark` : `unmark`, (saved) => Object.assign(saved, { personal: on }), t(`sandbox.contacts.listing.saveFailed`));
};

const toggleOffer = (offer: S2sCardOffer): void => {
    if (draft.value !== undefined) {
        const on = draft.value.offers.includes(offer);
        draft.value.offers = on ? draft.value.offers.filter((each) => each !== offer) : [...draft.value.offers, offer];
    }
};

const keywordCount = computed(() => wordsOf(draft.value?.keywords ?? ``).length);
const typedLanguages = computed(() => wordsOf(draft.value?.languages ?? ``).map(languageName).join(`, `));
const left = computed(() => S2S_CARD_DESCRIPTION_MAX - (draft.value?.description.length ?? 0));
</script>

<template>
    <RowGroup :label="t(`sandbox.contacts.profile.title`)" data-setting="contacts-card" data-profile>
        <template #info>
            <ProfileExplainer />
        </template>
        <template #actions>
            <Button :as="RouterLink" :to="contactsPath()" size="small" tier="quiet" :label="t(`sandbox.contacts.settings.open`)" />
        </template>

        <RowNote variant="block">
            <div class="flex min-w-0 items-center gap-3" data-profile-hero>
                <Avatar :size="44" :name="name" :src="sandboxFace(document.fingerprint)" />
                <div class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-base font-medium text-content">{{ name }}</span>
                    <span class="flex min-w-0 items-center gap-1">
                        <span class="truncate font-mono text-xs text-muted" data-profile-address>{{ address }}</span>
                        <CopyButton class="shrink-0" :text="address" :aria-label="t(`sandbox.contacts.profile.copyAddress`)" />
                    </span>
                </div>
            </div>
        </RowNote>

        <RowNote v-if="listingServed() && listing" variant="block">
            <dl class="flex flex-col gap-1">
                <ProfileField
                    v-bind="opener(`description`)"
                    field="description"
                    :label="t(`sandbox.contacts.profile.description`)"
                    :header="t(`sandbox.contacts.profile.descriptionHeader`)"
                    :saving="busy === `description`"
                    :can-save="canSave"
                    :changed="changed"
                    :problem="problem"
                    :notice="notice"
                    @save="keep(`description`)"
                >
                    <span v-if="listing.description !== ``" class="line-clamp-4 whitespace-pre-line">{{ listing.description }}</span>
                    <span v-else class="text-muted">{{ t(`sandbox.contacts.profile.descriptionEmpty`) }}</span>
                    <template #editor>
                        <label v-if="draft" class="flex flex-col gap-1">
                            <textarea
                                v-model="draft.description"
                                rows="5"
                                :maxlength="S2S_CARD_DESCRIPTION_MAX"
                                :placeholder="t(`sandbox.contacts.profile.descriptionPlaceholder`)"
                                :aria-label="t(`sandbox.contacts.profile.description`)"
                                :class="ui.input({ size: `sm` }, `w-full resize-y`)"
                                data-profile-input
                            />
                            <span v-if="left < 100" class="self-end text-2xs tabular-nums text-subtle">{{ t(`sandbox.contacts.add.left`, { count: left }, left) }}</span>
                        </label>
                    </template>
                </ProfileField>

                <ProfileField
                    v-if="advanced"
                    v-bind="opener(`keywords`)"
                    data-setting="contacts-keywords"
                    field="keywords"
                    :label="t(`sandbox.contacts.profile.keywords`)"
                    :header="t(`sandbox.contacts.profile.keywords`)"
                    :saving="busy === `keywords`"
                    :can-save="canSave"
                    :changed="changed"
                    :problem="problem"
                    :notice="notice"
                    @save="keep(`keywords`)"
                >
                    <span v-if="listing.keywords.length > 0">{{ listing.keywords.join(`, `) }}</span>
                    <span v-else class="text-muted">{{ t(`sandbox.contacts.profile.keywordsEmpty`) }}</span>
                    <template #editor>
                        <label v-if="draft" class="flex flex-col gap-1">
                            <input
                                v-model="draft.keywords"
                                type="text"
                                autocomplete="off"
                                :placeholder="t(`sandbox.contacts.profile.keywordsPlaceholder`)"
                                :aria-label="t(`sandbox.contacts.profile.keywords`)"
                                :class="ui.input({ size: `sm` }, `w-full`)"
                                data-profile-input
                            />
                            <span class="text-2xs tabular-nums text-subtle">{{ t(`sandbox.contacts.profile.keywordsHint`, { count: keywordCount, max: S2S_CARD_KEYWORDS_MAX }) }}</span>
                        </label>
                    </template>
                </ProfileField>

                <ProfileField
                    v-if="advanced"
                    v-bind="opener(`languages`)"
                    field="languages"
                    :label="t(`sandbox.contacts.profile.languages`)"
                    :header="t(`sandbox.contacts.profile.languages`)"
                    :saving="busy === `languages`"
                    :can-save="canSave"
                    :changed="changed"
                    :problem="problem"
                    :notice="notice"
                    @save="keep(`languages`)"
                >
                    <span v-if="listing.languages.length > 0">{{ listing.languages.map(languageName).join(`, `) }}</span>
                    <span v-else class="text-muted">{{ t(`sandbox.contacts.profile.languagesEmpty`) }}</span>
                    <template #editor>
                        <label v-if="draft" class="flex flex-col gap-1">
                            <input
                                v-model="draft.languages"
                                type="text"
                                autocomplete="off"
                                spellcheck="false"
                                :placeholder="t(`sandbox.contacts.profile.languagesPlaceholder`)"
                                :aria-label="t(`sandbox.contacts.profile.languages`)"
                                :class="ui.input({ size: `sm` }, `w-full font-mono`)"
                                data-profile-input
                            />
                            <!-- The codes as the reader's own words while they type them, so "de" is seen to be German before it is saved. -->
                            <span class="text-2xs text-subtle" data-profile-languages-read>{{ typedLanguages || t(`sandbox.contacts.profile.languagesHint`) }}</span>
                        </label>
                    </template>
                </ProfileField>

                <ProfileField
                    v-if="advanced"
                    v-bind="opener(`offers`)"
                    data-setting="contacts-offers"
                    field="offers"
                    :label="t(`sandbox.contacts.profile.offers`)"
                    :header="t(`sandbox.contacts.profile.offersHeader`)"
                    :saving="busy === `offers`"
                    :can-save="canSave"
                    :changed="changed"
                    :problem="problem"
                    :notice="notice"
                    @save="keep(`offers`)"
                >
                    <span v-if="listing.offers.length > 0">{{ listing.offers.map((offer) => grantLabel(offer).label).join(`, `) }}</span>
                    <span v-else class="text-muted">{{ t(`sandbox.contacts.profile.offersNone`) }}</span>
                    <template #editor>
                        <!-- Each grant says what it reaches and what it costs on the panel itself; the whole line is the press target. -->
                        <fieldset v-if="draft" class="-mx-2 flex flex-col">
                            <legend class="sr-only">{{ t(`sandbox.contacts.profile.offersHeader`) }}</legend>
                            <label
                                v-for="offer in S2S_CARD_OFFERS"
                                :key="offer"
                                class="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-overlay"
                                :data-profile-offer="offer"
                            >
                                <GrantFace :kind="offer" :on="draft.offers.includes(offer)" class="flex-1" />
                                <Checkbox :model-value="draft.offers.includes(offer)" :binary="true" size="small" :aria-label="grantLabel(offer).label" @update:model-value="toggleOffer(offer)" />
                            </label>
                        </fieldset>
                        <p class="text-2xs text-subtle">{{ t(`sandbox.contacts.profile.offersHint`) }}</p>
                    </template>
                </ProfileField>
            </dl>
        </RowNote>

        <!-- compat(daemon<1.469.0): one from before the mark answers none, and would not keep one. -->
        <template v-if="listingServed() && listing?.personal !== undefined">
            <Row as="label" :title="t(`sandbox.contacts.profile.personal`)" data-profile-personal>
                <template #hint>
                    <HintLanes
                        :title="t(`sandbox.contacts.profile.personalHint.title`)"
                        :lanes="[
                            {
                                steps: [
                                    { icon: `user`, text: t(`sandbox.contacts.profile.personalHint.yours`) },
                                    { icon: `users`, text: t(`sandbox.contacts.profile.personalHint.people`) },
                                ],
                            },
                            {
                                steps: [
                                    { icon: `box`, text: t(`sandbox.contacts.profile.personalHint.shared`) },
                                    { icon: `folder`, text: t(`sandbox.contacts.profile.personalHint.projects`) },
                                ],
                            },
                        ]"
                    />
                </template>
                <template #control>
                    <ToggleSwitch :model-value="personal" :disabled="busy !== undefined" :aria-label="t(`sandbox.contacts.profile.personal`)" @update:model-value="setPersonal" />
                </template>
            </Row>
            <!-- A field's own refusal shows in its editor, which is open while it is written. -->
            <RowNote v-if="notice && editing === undefined" variant="block"><Notice :of="notice" /></RowNote>
        </template>
    </RowGroup>
</template>
