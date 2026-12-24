<script setup lang="ts">
import type { SenderSeen } from "@intentic/sandbox-contract/schemas/automations";
import {
    Button,
    Icon,
    type IconName,
    Picker,
    type PickerOption,
    ProseField,
    SectionHeader,
    SegmentedControl,
    ToggleSwitch,
    ui,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import AutomationLabels from "./AutomationLabels.vue";
import type { TargetKind } from "./automationTarget";
import ConditionFields from "./fields/ConditionFields.vue";
import AssistantPicker from "./fields/AssistantPicker.vue";
import TriggerFields from "./fields/TriggerFields.vue";
import { useTriggerKinds } from "./fields/triggerKinds";
import EndsFields from "./schedule/EndsFields.vue";
import { since } from "./cronSchedule";
import { host } from "./host";
import { useConversations, useSenders } from "./useAutomations";
import { type SenderRuleDraft, splitIds } from "./senderRuleDraft";
import type { AutomationFormState } from "./useAutomationForm";
import { t } from "./i18n.js";
import ServicePicker from "./service/ServicePicker.vue";
import { useRoleOptions } from "./role/roleOptions";
import { modelsLine, rungChoices } from "./properties/rungWords";

// Shared create/edit fields use useAutomationForm, with content-sized When, Then and Runs as steps in a label rail.

const props = defineProps<{
    state: AutomationFormState;
    /** The template this form was prefilled from, named beside the Prompt label. */
    recipeNote?: string;
    /** Editing an existing automation: its name is its identity and cannot be retyped here. */
    nameLocked?: boolean;
}>();

const {
    form,
    isVisitorChat,
    listenerSource,
    starterPrompt,
    staleStarter,
    applyStarter,
    touched,
    markTouched,
    nameError,
    promptError,
    sendersOffered,
    addSenderRule,
    removeSenderRule,
    sendersError,
    targetsOffered,
    targetKinds,
    effectiveTarget,
    startsAgent,
    retireOffered,
    expiresAt,
    expiresError,
    conversationError,
    memberError,
} = props.state;

// Who its wakes act as: the built-ins and the cards, for the automation and for each sender rule, and the one sentence
// under the picker when a card it names is gone (roleOptions.ts).
const { roleOptions, ruleRoleOptions, roleHint } = useRoleOptions(form, isVisitorChat);
const { TRIGGER_TABS, whenCaption, kind } = useTriggerKinds(props.state);

// Who has written to this source, by name, so a rule is filled by a click rather than a copied id; read only while the
// block is open.
const { senders: seen } = useSenders(
    computed(() => form.provider),
    computed(() => sendersOffered.value && form.senders),
);
// Enough to recognise the regulars; a busy server's long tail stays a typed id.
const SEEN_SHOWN = 12;
const unnamed = (rule: SenderRuleDraft): readonly SenderSeen[] => {
    const named = new Set(splitIds(rule.ids));
    return seen.value.filter((person) => !named.has(person.id)).slice(0, SEEN_SHOWN);
};
const nameSender = (rule: SenderRuleDraft, id: string): void => {
    rule.ids = [...splitIds(rule.ids), id].join(`, `);
    markTouched(`senders`);
};
// The names behind a rule's ids, for the ones the roster knows; an id it has never heard from stays an id.
const knownNames = (rule: SenderRuleDraft): string[] =>
    splitIds(rule.ids).flatMap((id) => {
        const person = seen.value.find((candidate) => candidate.id === id);
        return person === undefined ? [] : [person.name];
    });
const OTHERS_OPTIONS = computed(
    () =>
        [
            { value: `ignore`, label: t(`automationFields.ignore`) },
            { value: `hold`, label: t(`automationFields.holdMe`) },
            { value: `allow`, label: t(`automationFields.answer`) },
        ] as const,
);
const othersCaption = (others: (typeof OTHERS_OPTIONS.value)[number][`value`]): string =>
    ({
        ignore: t(`automationFields.othersCaption.ignore`),
        hold: t(`automationFields.othersCaption.hold`),
        allow: t(`automationFields.othersCaption.allow`),
    })[others];

// Exposed so a submitting parent can focus the first invalid field; `promptInput` reaches inside `<ProseField>` to the
// actual element, not the component.
const nameInput = ref<HTMLInputElement>();
const promptField = ref<InstanceType<typeof ProseField>>();
const promptInput = computed(() => promptField.value?.field);
defineExpose({ nameInput, promptInput });

// Where its new agents run: a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), by its name and the models it tries in
// order. One loaded on no rung, or on a list of its own from before rungs, says so until a rung is picked.
const rungs = computed(() => rungChoices(host().models.rungs?.() ?? []));
// A rung the host does not list (its settings not read yet, or a host without the ladder) is still the one it is on, by id.
const rungOptions = computed<readonly PickerOption[]>(() => {
    const listed = rungs.value.map((rung) => ({ value: rung.value, label: rung.title }));
    return form.setup === `` || listed.some((option) => option.value === form.setup) ? listed : [...listed, { value: form.setup, label: form.setup }];
});
// The picked rung's models under it, as the service picker beside it says what its pick reaches.
const rungModels = computed(() => rungs.value.find((rung) => rung.value === form.setup)?.note);
const notOnRung = computed(() => {
    const own = modelsLine(props.state.ownModels.value.map((pin) => host().models.describe(pin).label));
    return own === undefined ? t(`rungProperty.none`) : t(`rungProperty.ownListOf`, { models: own });
});

/* ---- the check ---- */

/* ---- what it sets off ---- */

const TARGET_TABS = computed<readonly { value: TargetKind; label: string; icon: IconName }[]>(() =>
    [
        { value: `agent` as const, label: t(`automationFields.targetAgent`), icon: `sparkles` as const },
        { value: `conversation` as const, label: t(`automationFields.targetConversation`), icon: `comments` as const },
        { value: `assistant` as const, label: t(`automationFields.targetAssistant`), icon: `user` as const },
        { value: `notify` as const, label: t(`automationFields.targetNotify`), icon: `mobile` as const },
    ].filter(({ value }) => targetKinds.value.includes(value)),
);
const targetCaption = (target: TargetKind): string =>
    ({
        agent: t(`automationFields.targetCaption.agent`),
        conversation: t(`automationFields.targetCaption.conversation`),
        assistant: t(`automationFields.targetCaption.assistant`),
        notify: t(`automationFields.targetCaption.notify`),
        extension: t(`automationFields.targetCaption.extension`),
    })[target];
// The rail under "Then" says what the prompt is for, which the target decides.
const promptCaption = computed<string>(
    () =>
        ({
            agent: t(`automationFields.whatWakes`),
            conversation: t(`automationFields.whatConversationIsTold`),
            assistant: t(`automationFields.whatConversationIsTold`),
            notify: t(`automationFields.whatNotificationSays`),
            extension: t(`automationFields.whatExtensionIsHanded`),
        })[effectiveTarget.value],
);

// The board's conversations by title, newest first; read only while this target is picked. One the board no longer
// lists (archived, or gone) stays pickable as itself, so an edit does not silently re-point it.
const conversationsWanted = computed(() => effectiveTarget.value === `conversation`);
const { conversations, fetched: conversationsFetched } = useConversations(conversationsWanted);
const conversationOptions = computed<readonly PickerOption[]>(() => [
    ...conversations.value.map((conversation) => ({
        value: conversation.id,
        label: conversation.title ?? conversation.id,
        description: since(conversation.updatedAt),
    })),
    ...(form.conversationId !== `` && !conversations.value.some((conversation) => conversation.id === form.conversationId)
        ? [
              {
                  value: form.conversationId,
                  label: form.conversationId,
                  mono: true,
                  ...(conversationsFetched.value ? { description: t(`automationFields.notOnBoard`) } : {}),
              },
          ]
        : []),
]);

// The role decides what a new agent may reach, and what credentials a guard command runs with; a conversation runs
// as itself and a notification runs nothing, so with neither there is nobody to pick.
const roleShown = computed(() => startsAgent.value || form.condition === `guard`);
</script>

<template>
    <!-- `divide-y` puts a hairline between steps only, not around each one, so the panel reads as three sections, not three boxes. -->
    <div class="@container flex flex-col divide-y divide-line-subtle">
        <!-- The name is the daemon's upsert key; retyping it while editing would fork a new automation, not rename this one.
             The note is not, so an edit keeps the section for it alone. -->
        <section class="flex flex-col gap-2 pb-4 @2xl:flex-row @2xl:gap-6">
            <div class="flex flex-col gap-0.5 @2xl:w-48 @2xl:shrink-0">
                <SectionHeader :label="nameLocked ? t(`automationFields.note`) : t(`automationFields.name`)" />
                <span class="text-2xs text-subtle">{{ t(`automationFields.howYoullFindLater`) }}</span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
                <label v-if="!nameLocked" class="ui-field min-w-0 max-w-sm">
                    <input
                        ref="nameInput"
                        v-model="form.id"
                        placeholder="morning-briefing"
                        :class="[ui.input(), touched.has('name') && nameError ? 'ui-field-error-box' : '']"
                        @blur="markTouched('name')"
                    />
                    <span v-if="touched.has('name') && nameError" class="ui-field-error">
                        <Icon name="exclamation-triangle" class="text-2xs" />
                        {{ nameError }}
                    </span>
                </label>
                <AutomationLabels v-model:note="form.note" v-model:group="form.group" :name-locked="nameLocked" />
            </div>
        </section>

        <!-- WHEN -->
        <section class="flex flex-col gap-3 py-4 first:pt-0 @2xl:flex-row @2xl:gap-6">
            <div class="flex flex-col gap-0.5 @2xl:w-48 @2xl:shrink-0">
                <SectionHeader :label="t(`automationFields.when`)" />
                <span class="text-2xs text-subtle">{{ t(`automationFields.whatWakesAgent`) }}</span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
                <!-- Cap the tabs at `max-w-2xl` so one-word choices do not become wide slabs. -->
                <SegmentedControl v-model="kind" :options="TRIGGER_TABS" stretch class="max-w-2xl" />
                <p class="text-2xs text-subtle">{{ whenCaption }}</p>

                <TriggerFields :state="state" />

                <!-- HOW IT ENDS, so a watch never outlives what it was for: as it fires, or at a date. A one-time wake
                     already ends as it fires, so neither is offered there. -->
                <EndsFields
                    v-if="retireOffered"
                    v-model:stop-after-first="form.stopAfterFirst"
                    v-model:expires-at="form.expiresAt"
                    :at="expiresAt"
                    :error="touched.has(`expiresAt`) ? expiresError : undefined"
                    class="border-t border-line-subtle pt-3"
                    @update:expires-at="markTouched(`expiresAt`)"
                />
            </div>
        </section>

        <!-- IF: what decides, with no model, whether a fire goes ahead. -->
        <section class="flex flex-col gap-3 py-4 @2xl:flex-row @2xl:gap-6">
            <div class="flex flex-col gap-0.5 @2xl:w-48 @2xl:shrink-0">
                <SectionHeader :label="t(`automationFields.if`)" />
                <span class="text-2xs text-subtle">{{ t(`automationFields.whatHasToBeTrue`) }}</span>
            </div>
            <!-- Its own root is the column, so it takes the column's sizing here instead of sitting in a wrapper. -->
            <ConditionFields :state="state" class="min-w-0 flex-1" />
        </section>

        <!-- THEN -->
        <section class="flex flex-col gap-3 py-4 @2xl:flex-row @2xl:gap-6">
            <div class="flex flex-col gap-0.5 @2xl:w-48 @2xl:shrink-0">
                <SectionHeader :label="t(`automationFields.then`)" />
                <span class="text-2xs text-subtle">{{ promptCaption }}</span>
                <!-- Validation must agree with the trigger's payload shape. -->
                <span v-if="recipeNote" class="mt-1 text-2xs text-subtle">{{ t(`automationFields.starter`, { recipeNote }) }}</span>
                <span v-else-if="starterPrompt && form.prompt === starterPrompt" class="mt-1 text-2xs text-subtle">
                    {{ t(`automationFields.sStarterYoursTo`, { label: listenerSource.label }) }}</span
                >
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
                <!-- WHAT IT SETS OFF. A listener with a person behind it answers them, so it only ever starts an agent and is not asked. -->
                <template v-if="targetsOffered">
                    <SegmentedControl v-model="form.target" :options="TARGET_TABS" stretch class="max-w-2xl" />
                    <p class="text-2xs text-subtle">{{ targetCaption(form.target) }}</p>
                    <div v-if="form.target === `conversation`" class="ui-field max-w-md">
                        <Picker
                            v-model="form.conversationId"
                            :options="conversationOptions"
                            :placeholder="t(`automationFields.pickConversation`)"
                            :aria-label="t(`automationFields.conversationToContinue`)"
                            class="w-full"
                        />
                        <span v-if="touched.has(`conversation`) && conversationError" class="ui-field-error">
                            <Icon name="exclamation-triangle" class="text-2xs" />
                            {{ conversationError }}
                        </span>
                    </div>
                    <div v-if="form.target === `assistant`" class="ui-field max-w-md">
                        <AssistantPicker v-model="form.member" class="w-full" />
                        <span v-if="touched.has(`member`) && memberError" class="ui-field-error">
                            <Icon name="exclamation-triangle" class="text-2xs" />
                            {{ memberError }}
                        </span>
                    </div>
                </template>
                <label class="ui-field min-w-0 cursor-text">
                    <!-- Use the story editor's borderless prose field for this writing surface. -->
                    <ProseField
                        ref="promptField"
                        v-model="form.prompt"
                        :placeholder="
                            effectiveTarget === `notify` ? t(`automationFields.notifyPlaceholder`) : t(`automationFields.checkInboxSummarizeAnything`)
                        "
                        class="-mx-2 min-h-24"
                        @blur="markTouched('prompt')"
                    />
                    <span v-if="touched.has('prompt') && promptError" class="ui-field-error">
                        <Icon name="exclamation-triangle" class="text-2xs" />
                        {{ promptError }}
                    </span>
                    <!-- A starter left over from a different source; not the form's to rewrite, but worth flagging with a way to swap it. -->
                    <p v-else-if="staleStarter" class="flex flex-wrap items-baseline gap-x-1.5 text-2xs text-warning">
                        <Icon name="exclamation-triangle" class="text-2xs" />
                        <span>{{ t(`automationFields.sStarterSendsDifferent`, { label: staleStarter.label, label2: listenerSource.label }) }}</span>
                        <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="applyStarter">
                            {{ t(`automationFields.useStarter`, { label: listenerSource.label }) }}
                        </button>
                    </p>
                </label>
            </div>
        </section>

        <!-- RUNS AS -->
        <!-- This group defines the agent, wake cost, and unattended authority. -->
        <section class="flex flex-col gap-3 pt-4 @2xl:flex-row @2xl:gap-6">
            <!-- “How” distinguishes the agent's behavior from where it runs. -->
            <div class="flex flex-col gap-0.5 @2xl:w-48 @2xl:shrink-0">
                <SectionHeader :label="t(`automationFields.how`)" />
                <span class="text-2xs text-subtle">{{ t(`automationFields.whoRunsWhatPays`) }}</span>
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-3">
                <!-- Keep the same-shaped behavior and runtime pickers side by side. Only a new agent runs on a rung; a
                     conversation continues on its own model, and a notification runs none. -->
                <div v-if="roleShown" class="grid gap-3 @xl:grid-cols-2">
                    <div v-if="startsAgent" class="ui-field min-w-0">
                        <span class="ui-field-label">{{ t(`automationFields.runsOn`) }}</span>
                        <Picker
                            v-model="form.setup"
                            :options="rungOptions"
                            :placeholder="notOnRung"
                            :aria-label="t(`automationFields.runsOn`)"
                            class="w-full"
                        />
                        <p v-if="rungModels" class="text-2xs text-subtle">{{ rungModels }}</p>
                    </div>
                    <ServicePicker v-model="form.runAs" />
                    <div class="ui-field min-w-0">
                        <span class="ui-field-label">{{ t(`automationFields.role`) }}</span>
                        <!-- A pick by hand ends the trigger's default for a new automation (useRoleDefault.ts). -->
                        <Picker
                            v-model="form.actsAs"
                            :options="roleOptions"
                            @update:model-value="markTouched(`actsAs`)"
                            :aria-label="t(`automationFields.roleAutomationRuns`)"
                            class="w-full"
                        />
                    </div>
                </div>
                <!-- A blank Visitor chat uses the saved read-only role's boundary. -->
                <p v-if="isVisitorChat && form.actsAs === ``" class="-mt-1 text-2xs text-subtle">
                    {{ t(`automationFields.strangersWritePromptsSaving`) }}
                </p>
                <p v-else-if="roleShown && roleHint" class="-mt-1 text-2xs" :class="roleHint.tone">{{ roleHint.text }}</p>

                <!-- WHO IT ANSWERS: drawn only where the source vouches for who is writing; the Visitor chat keeps its own access above. -->
                <div v-if="sendersOffered" class="flex flex-col gap-3 border-t border-line-subtle pt-3">
                    <label class="flex items-center gap-2 text-xs text-content">
                        <ToggleSwitch v-model="form.senders" :aria-label="t(`automationFields.decidePerPersonWho`)" />
                        {{ t(`automationFields.decidePerPersonWho2`) }}
                    </label>
                    <template v-if="form.senders">
                        <div
                            v-for="(rule, index) in form.senderRules"
                            :key="index"
                            class="flex flex-col gap-2 rounded-md border border-line-subtle p-3"
                        >
                            <div class="flex items-start gap-2">
                                <div class="grid min-w-0 flex-1 gap-3" :class="listenerSource.senderGroup ? `@xl:grid-cols-2` : ``">
                                    <label class="ui-field min-w-0">
                                        <span class="ui-field-label">{{ listenerSource.sender?.label }}</span>
                                        <input
                                            v-model="rule.ids"
                                            :class="ui.input(`font-mono`)"
                                            :placeholder="listenerSource.sender?.placeholder"
                                            :aria-label="t(`automationFields.peopleRuleNames`, { index: index + 1 })"
                                            @blur="markTouched(`senders`)"
                                        />
                                        <!-- The roster's names for the ids typed, when it has heard from them; else where to find an id. -->
                                        <span v-if="knownNames(rule).length > 0" class="text-2xs text-subtle">{{
                                            knownNames(rule).join(` · `)
                                        }}</span>
                                        <span v-else-if="listenerSource.sender?.hint" class="text-2xs text-subtle">{{
                                            listenerSource.sender.hint
                                        }}</span>
                                    </label>
                                    <label v-if="listenerSource.senderGroup" class="ui-field min-w-0">
                                        <span class="ui-field-label">{{ listenerSource.senderGroup.label }}</span>
                                        <input
                                            v-model="rule.groups"
                                            :class="ui.input(`font-mono`)"
                                            :placeholder="listenerSource.senderGroup.placeholder"
                                            :aria-label="t(`automationFields.groupsRuleNames`, { index: index + 1 })"
                                            @blur="markTouched(`senders`)"
                                        />
                                        <span v-if="listenerSource.senderGroup.hint" class="text-2xs text-subtle">{{
                                            listenerSource.senderGroup.hint
                                        }}</span>
                                    </label>
                                </div>
                                <button
                                    type="button"
                                    :class="ui.iconButton()"
                                    :aria-label="t(`automationFields.removeRule`, { index: index + 1 })"
                                    v-tooltip.top="t(`automationFields.removeRule2`)"
                                    @click="removeSenderRule(index)"
                                >
                                    <Icon name="times" />
                                </button>
                            </div>
                            <!-- Seen recently: whoever has written, by name; a click stores the id the service vouches for. -->
                            <div v-if="unnamed(rule).length > 0" class="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-subtle">
                                <span>{{ t(`automationFields.seenRecently`) }}</span>
                                <button
                                    v-for="person in unnamed(rule)"
                                    :key="person.id"
                                    type="button"
                                    :class="ui.textButton({ tone: `quiet` })"
                                    v-tooltip.top="person.id"
                                    @click="nameSender(rule, person.id)"
                                >
                                    {{ person.name }}
                                </button>
                            </div>
                            <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
                                <div class="ui-field w-full min-w-0 max-w-xs">
                                    <span class="ui-field-label">{{ t(`automationFields.theyTalkTo`) }}</span>
                                    <Picker
                                        v-model="rule.actsAs"
                                        :options="ruleRoleOptions"
                                        :aria-label="t(`automationFields.roleRuleAnswers`, { index: index + 1 })"
                                        class="w-full"
                                    />
                                </div>
                                <ServicePicker v-model="rule.runAs" inherit class="w-full max-w-xs" />
                                <label class="flex items-center gap-2 text-xs text-content">
                                    <ToggleSwitch
                                        v-model="rule.requireApproval"
                                        :aria-label="t(`automationFields.holdMessagesRuleApproval`, { index: index + 1 })"
                                    />
                                    {{ t(`automationFields.holdMessagesMe`) }}
                                </label>
                            </div>
                        </div>
                        <Button
                            size="small"
                            tier="boring"
                            class="self-start"
                            :label="form.senderRules.length === 0 ? t(`automationFields.nameWhoAnswers`) : t(`automationFields.addMorePeople`)"
                            @click="addSenderRule"
                        >
                            <template #icon><Icon name="plus" /></template>
                        </Button>
                        <p v-if="sendersError !== undefined && touched.has(`senders`)" class="text-2xs text-danger">{{ sendersError }}</p>
                        <div class="flex flex-wrap items-center gap-3 text-xs text-content">
                            <span>{{ t(`automationFields.everyoneElse`) }}</span>
                            <SegmentedControl v-model="form.senderOthers" :options="OTHERS_OPTIONS" />
                        </div>
                        <p class="-mt-1 text-2xs text-subtle">{{ othersCaption(form.senderOthers) }}</p>
                    </template>
                </div>

                <!-- One line, since they compose: approval holds every fire for a click, the countdown holds it and starts by itself. -->
                <div class="flex flex-wrap items-center gap-x-6 gap-y-2" :class="roleShown ? `border-t border-line-subtle pt-3` : ``">
                    <label class="flex items-center gap-2 text-xs text-content">
                        <ToggleSwitch v-model="form.requireApproval" :aria-label="t(`automationFields.requireMyApprovalBefore`)" />
                        {{ t(`automationFields.requireMyApprovalBefore2`) }}
                    </label>
                    <!-- Approval always beats the hold; disabled, the field enforces that itself instead of a warning you had to read. -->
                    <label class="flex items-center gap-2 text-xs" :class="form.requireApproval ? `text-subtle` : `text-content`">
                        {{ t(`automationFields.holdEachRun`) }}
                        <input
                            v-model.number="form.holdForSeconds"
                            type="number"
                            min="0"
                            step="10"
                            class="w-20 font-mono"
                            :class="ui.input()"
                            :disabled="form.requireApproval"
                            :aria-label="t(`automationFields.secondsToHoldEach`)"
                        />
                        {{ t(`automationFields.seconds`) }}
                    </label>
                </div>
                <!-- Off by default: a run the model's safeguards stop waits for you, like any chat. On, it goes on unattended. -->
                <label class="flex items-center gap-2 text-xs text-content">
                    <ToggleSwitch v-model="form.safeguardFallback" :aria-label="t(`automationFields.safeguardFallback`)" />
                    {{ t(`automationFields.safeguardFallback`) }}
                </label>
                <!-- Said here, not just in the docs: with approval on, a visitor gets no live answer, only the approved one later (the visitor-chat outbox). -->
                <p v-if="form.requireApproval && isVisitorChat" class="-mt-1 text-2xs text-warning">
                    {{ t(`automationFields.visitorsWaitForApproval`) }}
                </p>

                <!-- Keep the extra job restriction folded because it is uncommon. -->
                <details v-if="roleShown && form.actsAs !== ``" class="text-xs">
                    <summary class="cursor-pointer text-muted hover:text-content">{{ t(`automationFields.narrowOneJobFurther`) }}</summary>
                    <div class="ui-field mt-2 max-w-sm">
                        <input
                            v-model="form.allowedTools"
                            :class="ui.input()"
                            :placeholder="t(`automationFields.readGrepGlob`)"
                            :aria-label="t(`automationFields.toolNamesJobMay`)"
                        />
                        <p class="text-2xs text-subtle">{{ t(`automationFields.toolNamesCommaSeparated`) }}</p>
                    </div>
                </details>
            </div>
        </section>
    </div>
</template>
