<!-- The Share dialog's answers: the title, a conversation's depth, who can open it, until when, and whether its owner hears
     when it is opened. One form for a new link and for a link already made, which differ only in what an empty password
     field and an unpicked expiry mean (keep what the link has). -->
<script setup lang="ts">
import type { ShareLink, ShareLinkExpiry } from "@intentic/sandbox-contract/schemas/share-link";
import { ChoiceRows, type ChoiceRow, formatDayMonth, Icon, SegmentedControl, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, ref, useId } from "vue";
import type { ShareDetail } from "@intentic/sandbox-contract/schemas/share";
import { ACCESS_GLYPH } from "../../models/share-links/shareLinkWords";
import { type DraftProblem, EXPIRIES, PASSWORD_MIN, type ShareAccessKind, type ShareDraft, TITLE_MAX } from "../../models/share-links/shareLinkDraft";
import EmailChipsField from "./EmailChipsField.vue";

const t = useT();

const {
    conversation = false,
    editing,
    problem,
    accessOnly = false,
} = defineProps<{
    /** Asks what of a conversation goes in. */
    conversation?: boolean;
    /** The link being changed, whose password and date are kept unless the reader changes them. */
    editing?: ShareLink | undefined;
    /** The field holding the press back, once the reader has pressed. */
    problem?: DraftProblem | undefined;
    /** Only the title and the depth: the page a conversation falls back to has no access to choose. */
    accessOnly?: boolean;
}>();
const draft = defineModel<ShareDraft>({ required: true });

const set = <K extends keyof ShareDraft>(key: K, value: ShareDraft[K]): void => {
    draft.value = { ...draft.value, [key]: value };
};

const ids = { access: useId(), expiry: useId(), notify: useId() };

const DETAILS = computed((): ChoiceRow<ShareDetail>[] => [
    { value: `messages`, title: t(`shareLinks.shareLinkForm.messagesOnly`), note: t(`shareLinks.shareLinkForm.messagesOnlyNote`) },
    { value: `everything`, title: t(`shareLinks.shareLinkForm.everything`), note: t(`shareLinks.shareLinkForm.everythingNote`) },
]);

const ACCESS = computed((): ChoiceRow<ShareAccessKind>[] => [
    { value: `link`, title: t(`shareLinks.words.accessLink`), note: t(`shareLinks.shareLinkForm.accessLinkNote`) },
    { value: `password`, title: t(`shareLinks.words.accessPassword`), note: t(`shareLinks.shareLinkForm.accessPasswordNote`) },
    { value: `invite`, title: t(`shareLinks.words.accessInvite`), note: t(`shareLinks.shareLinkForm.accessInviteNote`) },
]);

const EXPIRY_OPTIONS = computed(() =>
    EXPIRIES.map((value) => ({ value, label: value === `never` ? t(`shareLinks.words.never`) : t(`shareLinks.words.days`, { n: Number.parseInt(value, 10) }) })),
);

// An unpicked expiry (a link being changed keeps its own) lights no pill.
const expiryPicked = computed((): ShareLinkExpiry | `` => draft.value.expiry ?? ``);
const pickExpiry = (value: ShareLinkExpiry | ``): void => set(`expiry`, value === `` ? undefined : value);

// What the link being changed has now, beside the question, so an unpicked expiry reads as "keep this".
const expiresNow = computed(() => {
    if (editing === undefined) {
        return undefined;
    }
    return editing.expiresAt === null
        ? t(`shareLinks.shareLinkForm.nowNever`)
        : t(`shareLinks.shareLinkForm.nowUntil`, { date: formatDayMonth(editing.expiresAt) });
});

const keepsPassword = computed(() => editing?.access.kind === `password`);
const showPassword = ref(false);
</script>

<template>
    <div class="flex flex-col gap-5">
        <label class="ui-field">
            <span class="ui-field-label">{{ t(`shareLinks.shareLinkForm.title`) }}</span>
            <input
                :value="draft.title"
                :maxlength="TITLE_MAX"
                :class="ui.input()"
                :aria-invalid="problem === `title` || undefined"
                @input="set(`title`, ($event.target as HTMLInputElement).value)"
            />
        </label>

        <div v-if="conversation" class="flex flex-col gap-1.5">
            <span :id="`${ids.access}-detail`" class="text-sm font-medium text-content">{{ t(`shareLinks.shareLinkForm.whatToInclude`) }}</span>
            <ChoiceRows
                :model-value="draft.detail"
                :options="DETAILS"
                :labelled-by="`${ids.access}-detail`"
                across="sm"
                @update:model-value="$event !== undefined && set(`detail`, $event)"
            />
        </div>

        <template v-if="!accessOnly">
            <div class="flex flex-col gap-1.5">
                <span :id="ids.access" class="text-sm font-medium text-content">{{ t(`shareLinks.shareLinkForm.whoCanOpen`) }}</span>
                <!-- Each answer wears the glyph the Shared links list marks it with, so a reader learns it here once. -->
                <ChoiceRows
                    :model-value="draft.access"
                    :options="ACCESS"
                    :labelled-by="ids.access"
                    @update:model-value="$event !== undefined && set(`access`, $event)"
                >
                    <template #lead="{ option, on }">
                        <Icon :name="ACCESS_GLYPH[option.value]" class="text-base" :class="on ? `text-accent` : `text-subtle`" />
                    </template>
                </ChoiceRows>

                <label v-if="draft.access === `password`" class="ui-field mt-1">
                    <span class="ui-field-label">{{ t(`shareLinks.shareLinkForm.password`) }}</span>
                    <span class="relative flex">
                        <input
                            :value="draft.password"
                            :type="showPassword ? `text` : `password`"
                            autocomplete="new-password"
                            spellcheck="false"
                            :class="ui.input({}, `w-full pr-9`)"
                            :placeholder="keepsPassword ? t(`shareLinks.shareLinkForm.keepPassword`) : t(`shareLinks.shareLinkForm.atLeast`, { n: PASSWORD_MIN })"
                            :aria-invalid="problem === `password` || undefined"
                            @input="set(`password`, ($event.target as HTMLInputElement).value)"
                        />
                        <button
                            type="button"
                            :class="ui.iconButton()"
                            class="absolute top-1/2 right-1 -translate-y-1/2"
                            :aria-label="showPassword ? t(`shareLinks.shareLinkForm.hidePassword`) : t(`shareLinks.shareLinkForm.showPassword`)"
                            :aria-pressed="showPassword"
                            @click="showPassword = !showPassword"
                        >
                            <Icon :name="showPassword ? `eye-slash` : `eye`" class="text-xs" />
                        </button>
                    </span>
                    <span v-if="problem === `password`" class="ui-field-hint text-danger">{{
                        t(`shareLinks.shareLinkForm.atLeast`, { n: PASSWORD_MIN })
                    }}</span>
                </label>

                <div v-else-if="draft.access === `invite`" class="mt-1 flex flex-col gap-1">
                    <EmailChipsField
                        :model-value="draft.emails"
                        :label="t(`shareLinks.shareLinkForm.invite`)"
                        :invalid="problem === `emails` || problem === `bad-email`"
                        @update:model-value="set(`emails`, $event)"
                    />
                    <span v-if="problem === `emails`" class="ui-field-hint text-danger">{{ t(`shareLinks.shareLinkForm.addAnAddress`) }}</span>
                    <span v-else-if="problem === `bad-email`" class="ui-field-hint text-danger">{{ t(`shareLinks.shareLinkForm.notAnAddress`) }}</span>
                </div>
            </div>

            <div class="flex flex-col gap-1.5">
                <span class="flex items-baseline gap-2">
                    <span :id="ids.expiry" class="text-sm font-medium text-content">{{ t(`shareLinks.shareLinkForm.linkExpires`) }}</span>
                    <span v-if="expiresNow" class="text-xs text-subtle">{{ expiresNow }}</span>
                </span>
                <SegmentedControl
                    :model-value="expiryPicked"
                    :options="EXPIRY_OPTIONS"
                    :aria-labelledby="ids.expiry"
                    @update:model-value="pickExpiry"
                />
            </div>

            <label :for="ids.notify" class="flex cursor-pointer items-start justify-between gap-4">
                <span class="flex min-w-0 flex-col gap-0.5">
                    <span class="text-sm text-content">{{ t(`shareLinks.shareLinkForm.emailMe`) }}</span>
                    <span class="text-xs text-subtle">{{ t(`shareLinks.shareLinkForm.emailMeNote`) }}</span>
                </span>
                <ToggleSwitch :input-id="ids.notify" :model-value="draft.notify" class="shrink-0" @update:model-value="set(`notify`, $event)" />
            </label>
        </template>
    </div>
</template>
