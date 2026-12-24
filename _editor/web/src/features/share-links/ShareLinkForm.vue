<!-- A shared link's answers (ShareLinkDialog.vue): a conversation's depth and which of its turns, then who can open it,
     until when, and whether its owner hears when it is opened (the title is the panel's head). A link this sandbox keeps
     itself has no invitation and no email, which take the platform: both stay in place, held, saying what has them. One
     form for a new link and for a link already made, which differ only in what an empty password field and an unpicked
     expiry mean (keep what the link has).
     LAID OUT FOR A NARROW PANEL, ONE ANSWER A LINE (2026-12-14). Three access answers side by side in a 33rem dialog left
     each about 110px: every title broke over two lines, the notes over three, the glyphs floated beside them, and the
     owner called it cluttered. So the answers stand one under another and never go across, each a glyph and a title that
     says it all; the one thing an answer asks for (a password, the addresses) opens under the rows, in line with their
     titles; how long it lasts and the email are each a label and its control on one line, and a line under one only
     says what is true now. -->
<script setup lang="ts">
import type { ShareLink, ShareLinkExpiry } from "@intentic/sandbox-contract/schemas/share-link";
import { ChoiceRows, type ChoiceRow, formatDayMonth, Icon, SegmentedControl, ToggleSwitch, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId } from "vue";
import type { ShareDetail } from "@intentic/sandbox-contract/schemas/share";
import { ACCESS_GLYPH } from "../../models/share-links/shareLinkWords";
import { type DraftProblem, EXPIRIES, PASSWORD_MIN, type ShareAccessKind, type ShareDraft } from "../../models/share-links/shareLinkDraft";
import EmailChipsField from "./EmailChipsField.vue";
import ShareTurnPicker from "./ShareTurnPicker.vue";

const t = useT();

const {
    conversation = false,
    conversationId,
    editing,
    problem,
    here = false,
    paged = false,
} = defineProps<{
    /** Asks what of a conversation goes in. */
    conversation?: boolean;
    /** The conversation a new share is cut from, whose turns it lists to pick (a link already made keeps its own). */
    conversationId?: string | undefined;
    /** The link being changed, whose password and date are kept unless the reader changes them. */
    editing?: ShareLink | undefined;
    /** The field holding the press back, once the reader has pressed. */
    problem?: DraftProblem | undefined;
    /** This sandbox keeps the link itself: nobody is asked to sign in, and nobody is emailed. */
    here?: boolean;
    /** compat(daemon<1.470.0): only the depth, since anyone with the link opens such a page (olderPages.ts). */
    paged?: boolean;
}>();
const draft = defineModel<ShareDraft>({ required: true });

const set = <K extends keyof ShareDraft>(key: K, value: ShareDraft[K]): void => {
    draft.value = { ...draft.value, [key]: value };
};

const ids = { detail: useId(), access: useId(), expiry: useId(), notify: useId() };

const DETAILS = computed((): ChoiceRow<ShareDetail>[] => [
    { value: `messages`, title: t(`shareLinks.shareLinkForm.messagesOnly`), note: t(`shareLinks.shareLinkForm.messagesOnlyNote`) },
    { value: `everything`, title: t(`shareLinks.shareLinkForm.everything`), note: t(`shareLinks.shareLinkForm.everythingNote`) },
]);

// No line under one that can be picked: its title says what it means, and what an invite asks of its readers is said
// under its field.
const ACCESS = computed((): ChoiceRow<ShareAccessKind>[] => [
    { value: `link`, title: t(`shareLinks.words.accessLink`) },
    { value: `password`, title: t(`shareLinks.words.accessPassword`) },
    { value: `invite`, title: t(`shareLinks.words.accessInvite`), ...(here ? { note: t(`shareLinks.shareLinkForm.needsSnapshot`), disabled: true } : {}) },
]);

const EXPIRY_OPTIONS = computed(() =>
    EXPIRIES.map((value) => ({ value, label: value === `never` ? t(`shareLinks.words.never`) : t(`shareLinks.words.days`, { n: Number.parseInt(value, 10) }) })),
);

// An unpicked expiry (a link being changed keeps its own) lights no pill.
const expiryPicked = computed((): ShareLinkExpiry | `` => draft.value.expiry ?? ``);
const pickExpiry = (value: ShareLinkExpiry | ``): void => set(`expiry`, value === `` ? undefined : value);

// What the link being changed has now, under the label, so an unpicked expiry reads as "keep this".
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
        <div v-if="conversation" class="flex flex-col gap-1.5">
            <span :id="ids.detail" class="text-sm font-medium text-content">{{ t(`shareLinks.shareLinkForm.whatToInclude`) }}</span>
            <ChoiceRows
                :model-value="draft.detail"
                :options="DETAILS"
                :labelled-by="ids.detail"
                across="never"
                @update:model-value="$event !== undefined && set(`detail`, $event)"
            />
            <ShareTurnPicker
                v-if="conversationId && !editing"
                class="mt-2"
                :conversation-id="conversationId"
                :model-value="draft.turns"
                :invalid="problem === `turns`"
                @update:model-value="set(`turns`, $event)"
            />
        </div>

        <template v-if="!paged">
            <div class="flex flex-col gap-1.5">
                <span :id="ids.access" class="text-sm font-medium text-content">{{ t(`shareLinks.shareLinkForm.whoCanOpen`) }}</span>
                <!-- Each answer wears the glyph the Shared links list marks it with, so a reader learns it here once. -->
                <ChoiceRows
                    :model-value="draft.access"
                    :options="ACCESS"
                    :labelled-by="ids.access"
                    across="never"
                    @update:model-value="$event !== undefined && set(`access`, $event)"
                >
                    <template #lead="{ option, on }">
                        <Icon :name="ACCESS_GLYPH[option.value]" class="w-4 text-base" :class="on ? `text-accent` : `text-subtle`" />
                    </template>
                </ChoiceRows>

                <!-- In line with the titles above (the glyph's 16px and the row's 12px gap), so it reads as the answer's own. -->
                <div v-if="draft.access === `password`" class="mt-1 flex flex-col gap-1.5 pl-7">
                    <span class="relative flex">
                        <input
                            :value="draft.password"
                            :type="showPassword ? `text` : `password`"
                            autocomplete="new-password"
                            spellcheck="false"
                            :class="ui.input({}, `w-full pr-9`)"
                            :aria-label="t(`shareLinks.shareLinkForm.password`)"
                            :placeholder="
                                keepsPassword ? t(`shareLinks.shareLinkForm.keepPassword`) : t(`shareLinks.shareLinkForm.passwordAtLeast`, { n: PASSWORD_MIN })
                            "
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
                    <span v-if="problem === `password`" class="ui-field-error">{{ t(`shareLinks.shareLinkForm.atLeast`, { n: PASSWORD_MIN }) }}</span>
                </div>

                <div v-else-if="draft.access === `invite`" class="mt-1 flex flex-col gap-1.5 pl-7">
                    <EmailChipsField
                        :model-value="draft.emails"
                        :label="t(`shareLinks.shareLinkForm.invite`)"
                        :invalid="problem === `emails` || problem === `bad-email`"
                        @update:model-value="set(`emails`, $event)"
                    />
                    <span v-if="problem === `emails`" class="ui-field-error">{{ t(`shareLinks.shareLinkForm.addAnAddress`) }}</span>
                    <span v-else-if="problem === `bad-email`" class="ui-field-error">{{ t(`shareLinks.shareLinkForm.notAnAddress`) }}</span>
                    <span v-else class="text-xs text-subtle">{{ t(`shareLinks.shareLinkForm.accessInviteNote`) }}</span>
                </div>
            </div>

            <div class="flex flex-col gap-3">
                <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                    <span class="flex min-w-0 flex-col">
                        <span :id="ids.expiry" class="text-sm text-content">{{ t(`shareLinks.shareLinkForm.expires`) }}</span>
                        <span v-if="expiresNow" class="text-xs text-subtle">{{ expiresNow }}</span>
                    </span>
                    <SegmentedControl
                        :model-value="expiryPicked"
                        :options="EXPIRY_OPTIONS"
                        :aria-labelledby="ids.expiry"
                        @update:model-value="pickExpiry"
                    />
                </div>

                <div class="flex flex-col gap-0.5">
                    <label :for="ids.notify" class="flex items-center justify-between gap-4" :class="here ? undefined : `cursor-pointer`">
                        <span class="min-w-0 text-sm" :class="here ? `text-subtle` : `text-content`">{{ t(`shareLinks.shareLinkForm.emailMe`) }}</span>
                        <ToggleSwitch
                            :input-id="ids.notify"
                            :model-value="draft.notify"
                            :disabled="here"
                            class="shrink-0"
                            @update:model-value="set(`notify`, $event)"
                        />
                    </label>
                    <span v-if="here" class="text-xs text-subtle">{{ t(`shareLinks.shareLinkForm.needsSnapshot`) }}</span>
                    <!-- Only once it is on: what turning it on gives away. -->
                    <span v-else-if="draft.notify" class="text-xs text-subtle">{{ t(`shareLinks.shareLinkForm.emailMeNote`) }}</span>
                </div>
            </div>
        </template>
    </div>
</template>
