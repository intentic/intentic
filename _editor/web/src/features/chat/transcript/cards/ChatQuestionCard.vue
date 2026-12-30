<!-- The AskUserQuestion card: the ask, the options, and the answer being composed. -->
<script setup lang="ts">
import { Icon, type IconName } from "@intentic/ui";
import { basename } from "@intentic/ui/path";
import { type AskQuestion, sharedOwnWords } from "@intentic/sandbox-contract/events/requests";
import { AWAY_MINUTES_DEFAULT } from "@intentic/sandbox-contract/schemas/when-away";
import { type ComponentPublicInstance, computed, inject, nextTick, ref, shallowRef, watch } from "vue";
import ChatAnswerField from "../../composer/answer/ChatAnswerField.vue";
import { type SecretToKeep, secretGiven, useSecretAnswer } from "../../composer/answer/secretAnswer";
import { openQuestion, type QuestionAnswer, releaseQuestion } from "../../drafts/questionAnswer";
import { answerStarted, OTHER_LABEL } from "../../drafts/questionDraft";
import type { PendingAttachment } from "../../drafts/useChatAttachments";
import ChatAttachmentStrip from "../../composer/ChatAttachmentStrip.vue";
import { PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import ChatCard, { CARD_ANSWERS_WITHHELD } from "../../../../components/ChatCard.vue";
import ChatDecisionButton from "../../../../components/ChatDecisionButton.vue";
import ChatDocumentBody from "./ChatDocumentBody.vue";
import { type CardAnswer, FILES_ONLY_ANSWER } from "../../../../models/conversations/session/cardReplies";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import { documentDrawn, questionStatus } from "./cardStatus";
import { useT } from "@intentic/ui/i18n";

const t = useT();

const props = defineProps<{ message: ChatMessage; settling: boolean; reply: (answer: CardAnswer) => Promise<void> }>();
const card = computed(() => props.message.question!);
// A reader who follows this chat without driving it reads the options as a list, with nothing to pick (ChatCard says
// who it waits on in place of the answers).
const withheld = inject(CARD_ANSWERS_WITHHELD, undefined);
const choosing = computed(() => card.value.status === `pending` && withheld?.value === undefined);

// A multi-question card takes a generic title, since no one of its asks can stand for the rest.
const title = computed(() => (card.value.questions.length > 1 ? t(`chat.chatQuestionCard.fewQuestions`) : (card.value.questions[0]?.question ?? ``)));

// One free-text field per row, indexed so picking a row can focus its caret.
const ownFields = ref<Record<number, InstanceType<typeof ChatAnswerField> | undefined>>({});
const setOwnField = (index: number, field: Element | ComponentPublicInstance | null): void => {
    // SAFETY: the one component this ref function is bound on.
    ownFields.value[index] = (field as InstanceType<typeof ChatAnswerField> | null) ?? undefined;
};

const pane = inject(PANE_VIEW, undefined);
const { activeSandboxId } = useSandbox();
const box = computed(() => pane?.conversation.value.box.value);

// Cards can be redrawn or reused. Only a pending question the reader can answer borrows its session's draft.
const answer = shallowRef<QuestionAnswer>();
watch(
    [() => card.value.requestId, () => card.value.status, choosing, box, activeSandboxId],
    ([id, status, editing, at, sandboxId], _, onCleanup) => {
        if (!editing) {
            answer.value = undefined;
            if (status !== `pending`) {
                releaseQuestion(id, at, true);
            }
            return;
        }
        const held = openQuestion(id, card.value.questions, at, sandboxId);
        answer.value = held;
        onCleanup(() => {
            held.readers.value -= 1;
        });
    },
    { immediate: true },
);
const selections = computed(() => answer.value?.selections.value ?? {});
const otherTexts = computed(() => answer.value?.otherTexts.value ?? {});
const secrets = computed(() => answer.value?.secrets.value ?? {});
const filesOf = (index: number): PendingAttachment[] => answer.value?.files[index]?.value ?? [];
const isSelected = (index: number, label: string): boolean => (selections.value[index] ?? []).includes(label);

// Toggles a pick for any row including Other: single-select replaces, multi-select accumulates, re-click clears.
const toggleOption = (question: AskQuestion, index: number, label: string): void => {
    const current = selections.value[index] ?? [];
    const next = question.multiSelect
        ? current.includes(label)
            ? current.filter((l) => l !== label)
            : [...current, label]
        : current.includes(label)
          ? []
          : [label];
    answer.value!.selections.value = { ...selections.value, [index]: next };
    // Focuses the Other field once it renders.
    if (label === OTHER_LABEL && next.includes(OTHER_LABEL)) {
        void nextTick(() => ownFields.value[index]?.focus());
    }
};

// Marker icon: square/checkbox for multi-select, circle/radio for single-select; shape, text, and ARIA role agree.
const markFor = (question: AskQuestion, selected: boolean): IconName => {
    if (question.multiSelect) {
        return selected ? `check-square` : `square`;
    }
    return selected ? `check-circle` : `circle`;
};

// Backs the multi-select hint's running count.
const pickedCount = (index: number): number => (selections.value[index] ?? []).length;

const otherValue = (index: number): string => otherTexts.value[index] ?? ``;
const setOther = (index: number, value: string): void => {
    answer.value!.otherTexts.value = { ...otherTexts.value, [index]: value };
};
const setSecret = (index: number, value: string | undefined): void => {
    const { [index]: _, ...others } = secrets.value;
    answer.value!.secrets.value = value === undefined ? others : { ...others, [index]: value };
};
// A question with nothing to pick from is its field, with no row to pick first.
const inOwnWords = (index: number): boolean => card.value.questions[index]?.options.length === 0 || isSelected(index, OTHER_LABEL);
const secretFor = (index: number): string | undefined => {
    const value = inOwnWords(index) ? secrets.value[index] : undefined;
    return secretGiven(value) ? value : undefined;
};

// The row's files that are on disk; one still uploading or failed holds Submit back instead (filesSettled).
const landedFiles = (index: number): PendingAttachment[] => filesOf(index).filter((file) => file.status === `done`);
const filesSettled = (index: number): boolean => filesOf(index).every((file) => file.status === `done`);

// Other picked but blank counts as unfinished, blocking Submit rather than being dropped silently; a file alone is an
// answer, the words being optional beside a screenshot.
const otherPending = (index: number): boolean =>
    inOwnWords(index) && otherValue(index).trim().length === 0 && secretFor(index) === undefined && filesOf(index).length === 0;

// Resolves picks to answer values, swapping the Other sentinel for its typed text.
const picksFor = (index: number): string[] => {
    const typed = otherValue(index).trim();
    const own = typed.length > 0 ? [typed] : landedFiles(index).length > 0 ? [FILES_ONLY_ANSWER] : [];
    return [...(selections.value[index] ?? []).filter((label) => label !== OTHER_LABEL), ...(inOwnWords(index) ? own : [])];
};

// The files an answer carries: only an Other row's, and only while Other is picked.
const filesFor = (index: number): string[] => (inOwnWords(index) ? landedFiles(index).map((file) => file.path) : []);

const { busy: keeping, keep } = useSecretAnswer(() => pane?.conversation.value);
const canSubmit = computed(
    () =>
        !keeping.value &&
        card.value.questions.every(
            (_, index) => (picksFor(index).length > 0 || inOwnWords(index)) && !otherPending(index) && (!inOwnWords(index) || filesSettled(index)),
        ),
);
// Each value goes to the store and its reference into the answer; one that cannot be stored holds the answer back, with why under its field.
const storeSecrets = (): Promise<boolean> =>
    keep(
        card.value.questions.flatMap(({ question }, index): SecretToKeep[] => {
            const value = secretFor(index);
            return value === undefined
                ? []
                : [
                      {
                          asked: question,
                          value,
                          kept: (reference) => {
                              setOther(index, [otherValue(index).trim(), reference].filter(Boolean).join(` `));
                              setSecret(index, undefined);
                          },
                      },
                  ];
        }),
    );

const submitAnswers = async (): Promise<void> => {
    if (!canSubmit.value || props.settling || !(await storeSecrets())) {
        return;
    }
    const answers: Record<string, string[]> = {};
    const attachments: Record<string, string[]> = {};
    card.value.questions.forEach((question, index) => {
        answers[question.question] = picksFor(index);
        const files = filesFor(index);
        if (files.length > 0) {
            attachments[question.question] = files;
        }
    });
    await props.reply({ kind: `question`, answers, ...(Object.keys(attachments).length > 0 ? { attachments } : {}) });
};

// Dismiss ends the turn and drops whatever was picked, so with an answer under way it asks once first; picking again
// takes the question back off the table.
const confirmingDismiss = ref(false);
const started = (): boolean => answer.value !== undefined && (answerStarted(answer.value.snapshot()) || Object.values(secrets.value).some(secretGiven));
watch([() => JSON.stringify(answer.value?.snapshot()), secrets], () => (confirmingDismiss.value = false));
const dismiss = async (): Promise<void> => {
    if (!confirmingDismiss.value && started()) {
        confirmingDismiss.value = true;
        return;
    }
    confirmingDismiss.value = false;
    await props.reply({ kind: `question`, cancelled: true });
};

// A decided question keeps every option, marking which were picked; a typed answer joins as an option-less row.
interface DecidedOption {
    readonly label: string;
    readonly description?: string;
    readonly picked: boolean;
}

// Answered for a reader who was away (agent/away): `saved` chose nothing, so the words the agent was handed
// are no pick to draw; the line under the options says what happened instead.
const awaySaved = computed(() => card.value.night?.outcome === `saved`);
const awayLine = computed(() => {
    const night = card.value.night;
    if (night === undefined || night.outcome === `approved`) {
        return undefined;
    }
    const picked = night.outcome === `picked`;
    const { away, left, minutes = AWAY_MINUTES_DEFAULT, until } = night;
    // A card from before 2026-12-22, answered inside the night hours there were until then.
    if (away !== true) {
        return picked ? t(`chat.chatQuestionCard.nightPicked`, { until }) : t(`chat.chatQuestionCard.nightSaved`, { until });
    }
    if (left === true) {
        return picked ? t(`chat.chatQuestionCard.leftPicked`) : t(`chat.chatQuestionCard.leftSaved`);
    }
    return picked ? t(`chat.chatQuestionCard.awayPicked`, { minutes }) : t(`chat.chatQuestionCard.awaySaved`, { minutes });
});

// One reply in the reader's own words to every question at once (the composer's, composerAnswer): drawn once under the
// questions, not repeated as each one's pick.
const sharedAnswer = computed(() => (awaySaved.value ? undefined : sharedOwnWords(card.value.questions, card.value.answers)));

const decidedOptions = (question: AskQuestion): DecidedOption[] => {
    const picks = sharedAnswer.value === undefined && !awaySaved.value ? (card.value.answers?.[question.question] ?? []) : [];
    const typed = picks.filter((pick) => !question.options.some((option) => option.label === pick));
    return [
        ...question.options.map((option) => ({ label: option.label, description: option.description, picked: picks.includes(option.label) })),
        ...typed.map((label) => ({ label, picked: true })),
    ];
};

// The files that went with a decided answer, drawn as a sent prompt's are.
const decidedFiles = (question: AskQuestion): { name: string; path: string }[] =>
    (card.value.attachments?.[question.question] ?? []).map((path) => ({ name: basename(path), path }));
</script>

<template>
    <!-- The ask wraps in full rather than truncating, so it reads as the sentence it is (ChatCard's `prose` mode). -->
    <ChatCard icon="comments" icon-class="text-link" prose :title="title" :status="questionStatus(card)">
        <!-- The write-up this turn produced that the options refer to (agent.ts attaches it); folds once already drawn elsewhere. -->
        <ChatDocumentBody
            v-if="card.document"
            :document="card.document"
            foldable
            in-card
            :open="!documentDrawn(message, card.document)"
            max-height="min(58dvh, 40rem)"
            class="chat-card-doc-bottom-rule"
        />
        <div class="chat-card-body flex flex-col gap-4">
            <div v-for="(question, index) in card.questions" :key="index" class="flex flex-col gap-1">
                <!-- Only on a multi-question card, where the header's title cannot be this ask. -->
                <span v-if="card.questions.length > 1" class="chat-question-title text-xs font-semibold text-content">{{
                    question.question
                }}</span>

                <template v-if="choosing">
                    <!-- States in words what the square marks say by shape; becomes a running count once picked. -->
                    <span v-if="question.multiSelect && question.options.length > 0" class="text-2xs text-subtle">{{
                        pickedCount(index) > 0
                            ? t(`chat.chatQuestionCard.selected`, { index: pickedCount(index) })
                            : t(`chat.chatQuestionCard.selectAllApply`)
                    }}</span>
                    <!-- ARIA roles mirror the marks; the Other text field stays outside the group, since it is that row's payload. -->
                    <div v-if="question.options.length > 0" :role="question.multiSelect ? 'group' : 'radiogroup'" :aria-label="question.question">
                        <button
                            v-for="option in question.options"
                            :key="option.label"
                            type="button"
                            :role="question.multiSelect ? 'checkbox' : 'radio'"
                            :aria-checked="isSelected(index, option.label)"
                            class="chat-option ui-row-select"
                            :class="{ 'ui-row-select-on': isSelected(index, option.label) }"
                            @click="toggleOption(question, index, option.label)"
                        >
                            <Icon
                                class="chat-option-mark text-2xs"
                                :name="markFor(question, isSelected(index, option.label))"
                                :class="isSelected(index, option.label) ? 'text-accent' : 'text-subtle'"
                            />
                            <!-- Muted, not subtle: the description is read before choosing, not glanced past. -->
                            <span class="flex min-w-0 flex-col gap-0.5">
                                <span data-select-title class="text-xs font-medium text-content">{{ option.label }}</span>
                                <span class="text-2xs leading-snug text-muted">{{ option.description }}</span>
                                <!-- Preformatted mock-up (ASCII layout, diff, config), so options are compared side by side. -->
                                <pre v-if="option.preview" class="chat-option-preview">{{ option.preview }}</pre>
                            </span>
                        </button>
                        <!-- The custom-answer field stays below the ordinary Other option. -->
                        <button
                            type="button"
                            :role="question.multiSelect ? 'checkbox' : 'radio'"
                            :aria-checked="isSelected(index, OTHER_LABEL)"
                            class="chat-option ui-row-select"
                            :class="{ 'ui-row-select-on': isSelected(index, OTHER_LABEL) }"
                            @click="toggleOption(question, index, OTHER_LABEL)"
                        >
                            <Icon
                                class="chat-option-mark text-2xs"
                                :name="markFor(question, isSelected(index, OTHER_LABEL))"
                                :class="isSelected(index, OTHER_LABEL) ? 'text-accent' : 'text-subtle'"
                            />
                            <span class="flex min-w-0 flex-col gap-0.5">
                                <span data-select-title class="text-xs font-medium text-content">{{ t(`chat.chatQuestionCard.other`) }}</span>
                                <span class="text-2xs leading-snug text-muted">{{
                                    question.multiSelect ? t(`chat.chatQuestionCard.addAnswerInOwn`) : t(`chat.chatQuestionCard.answerInOwnWords`)
                                }}</span>
                            </span>
                        </button>
                    </div>
                    <!-- The one framed thing on the card, in the column the labels stand in where there are any. Takes files dropped on it for
                         this answer, ahead of the pane's composer. -->
                    <div v-if="answer && inOwnWords(index)" class="flex flex-col gap-1" :class="question.options.length > 0 && `chat-option-field`">
                        <ChatAnswerField
                            :key="answer.key"
                            :ref="(field) => setOwnField(index, field)"
                            :at="answer.key"
                            :index="index"
                            :words="otherValue(index)"
                            :secret="secrets[index]"
                            :placeholder="t(`chat.chatQuestionCard.typeAnswer`)"
                            switches
                            @update:words="setOther(index, $event)"
                            @update:secret="setSecret(index, $event)"
                            @enter="submitAnswers"
                        />
                        <!-- Shown from the moment the row is picked, not as an error; explains the disabled Submit. -->
                        <span v-if="question.options.length > 0 && otherPending(index)" class="text-2xs text-subtle">{{ t(`chat.chatQuestionCard.writeAnswerToSubmit`) }}</span>
                    </div>
                </template>
                <!-- Frozen view of a decided question: no affordances and no preview, since choosing is already done. The taken
                     option is marked as a live pick is, by its check and its label's ink, never a ground. -->
                <template v-else>
                    <div role="list">
                        <div
                            v-for="option in decidedOptions(question)"
                            :key="option.label"
                            role="listitem"
                            class="chat-option"
                            :class="{ 'ui-row-select-on': option.picked }"
                        >
                            <span class="chat-option-mark">
                                <Icon v-if="option.picked" name="check" class="text-2xs text-accent" />
                            </span>
                            <span class="flex min-w-0 flex-col gap-0.5">
                                <span data-select-title class="text-xs font-medium" :class="option.picked ? 'text-content' : 'text-muted'">
                                    <span v-if="option.picked" class="sr-only">{{ t(`chat.chatQuestionCard.chosen`) }} </span>{{ option.label }}
                                </span>
                                <!-- Rejected options keep the live card's description colour; only the label dims. -->
                                <span v-if="option.description" class="text-2xs leading-snug text-muted">{{ option.description }}</span>
                            </span>
                        </div>
                    </div>
                    <!-- The files that went with the answer, outside the list since they are not options. -->
                    <ChatAttachmentStrip
                        v-if="sharedAnswer === undefined && decidedFiles(question).length > 0"
                        :attachments="decidedFiles(question)"
                        class="flex-wrap pt-1"
                    />
                </template>
            </div>
            <!-- The one answer the reader wrote to all of them, as a picked row of its own after the last question. -->
            <div v-if="!choosing && sharedAnswer !== undefined" class="flex flex-col gap-1">
                <div class="chat-option ui-row-select-on">
                    <span class="chat-option-mark"><Icon name="check" class="text-2xs text-accent" /></span>
                    <span data-select-title class="min-w-0 whitespace-pre-wrap text-xs font-medium text-content"
                        ><span class="sr-only">{{ t(`chat.chatQuestionCard.chosen`) }} </span>{{ sharedAnswer }}</span
                    >
                </div>
                <ChatAttachmentStrip
                    v-if="card.questions[0] && decidedFiles(card.questions[0]).length > 0"
                    :attachments="decidedFiles(card.questions[0])"
                    class="flex-wrap pt-1"
                />
            </div>
            <!-- Who answered, when it was not the reader. -->
            <p v-if="awayLine" class="flex items-start gap-1.5 text-2xs leading-snug text-muted">
                <Icon name="moon" class="shrink-0 text-2xs" />{{ awayLine }}
            </p>
        </div>
        <!-- In the shared answer row, like every other card, not floating under the last option. -->
        <template v-if="card.status === 'pending'" #actions>
            <!-- Dismiss ends the turn (CardReplies.reply, afterReply); the tooltip says so before the click, and with an answer picked it asks first. -->
            <template v-if="confirmingDismiss">
                <span class="text-2xs text-warning" role="alert">{{ t(`chat.chatQuestionCard.dismissDropsAnswer`) }}</span>
                <ChatDecisionButton tone="secondary" :disabled="settling" @click="dismiss">{{
                    t(`chat.chatQuestionCard.dismissAnyway`)
                }}</ChatDecisionButton>
                <ChatDecisionButton tone="secondary" :disabled="settling" @click="confirmingDismiss = false">{{
                    t(`chat.chatQuestionCard.keepAnswer`)
                }}</ChatDecisionButton>
            </template>
            <ChatDecisionButton v-else tone="secondary" :disabled="settling" v-tooltip.bottom="t(`chat.words.stopsTurn`)" @click="dismiss">{{
                t(`ui.action.dismiss`)
            }}</ChatDecisionButton>
            <ChatDecisionButton tone="primary" icon="check" :disabled="!canSubmit || settling" :loading="keeping" @click="submitAnswers">{{
                t(`chat.chatQuestionCard.submit`)
            }}</ChatDecisionButton>
        </template>
    </ChatCard>
</template>
