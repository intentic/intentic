<!-- A new automation, drawn as the open row it will become: its name and note written in its head, then the same document and column of settings an opened automation has, each value changed where it is read. Nothing is sent until Create. -->
<script setup lang="ts">
import { AUTOMATION_JOB_SETUP, type Automation, type AutomationSummary, type AutomationTemplate } from "@intentic/sandbox-contract/schemas/automations";
import { localZone, zoneLabel } from "@intentic/sandbox-contract/time";
import {
    Button,
    CopyButton,
    DisclosureRow,
    Icon,
    LeaveAsk,
    MarkdownDocument,
    Notice,
    noticeOf,
    RowGroup,
    Section,
    ui,
    useKeptForm,
    localInputOf,
} from "@intentic/extension-ui";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import AutomationFields from "../AutomationFields.vue";
import { availableTemplates, type AvailableSource, TRIGGER_ICON, useWatchKinds } from "../catalog";
import ConditionFields from "../fields/ConditionFields.vue";
import VisitorChatFields from "../fields/VisitorChatFields.vue";
import { host } from "../host";
import { useRoleDefault } from "../role/useRoleDefault";
import GateProperty from "../properties/GateProperty.vue";
import WorkProperty from "../properties/WorkProperty.vue";
import GroupProperty from "../properties/GroupProperty.vue";
import PropertyRow from "../properties/PropertyRow.vue";
import { FIXED_VALUE } from "../properties/propertyLook";
import ReactsProperty from "../properties/ReactsProperty.vue";
import RoleProperty from "../properties/RoleProperty.vue";
import RungProperty from "../properties/RungProperty.vue";
import ServiceProperty from "../properties/ServiceProperty.vue";
import { type AutomationChange, provideDraftWriter } from "../properties/useAutomationPatch";
import { isVisitorChat as isChat, openVisitorChatInstall, useAutomations, useSandboxZone, webhookUrl } from "../useAutomations";
import { type FormWords, triggerKey, useAutomationForm } from "../useAutomationForm";
import { NEW_AUTOMATION } from "./keptDraft";
import EndsProperty from "./EndsProperty.vue";
import TemplatePicker from "./TemplatePicker.vue";
import ThenProperty from "./ThenProperty.vue";
import WhenProperty from "./WhenProperty.vue";
import { onSendKey } from "../sendKey";
import { t } from "../i18n.js";

const { prefill, at, listenerSources, templates } = defineProps<{
    prefill?: AutomationTemplate;
    /** A moment picked on the calendar: the draft opens as a one-time wake there. */
    at?: number;
    listenerSources: readonly AvailableSource[];
    templates: readonly AutomationTemplate[];
}>();
const emit = defineEmits<{ created: [id: string]; close: [] }>();

const { automations, save } = useAutomations();
const sandboxZone = useSandboxZone();
const state = useAutomationForm(
    computed(() => listenerSources),
    computed(() => templates),
    sandboxZone,
    useWatchKinds(),
);
const { form, touched, markTouched, touchAll, valid, build, loadTemplate, isVisitorChat, retireOffered, targetsOffered, startsAgent, effectiveTarget } = state;
// Who a new automation acts as follows its trigger until the picker is touched: Full access for a plain schedule, No
// accounts for anything that brings outside words in.
useRoleDefault(form, touched);

// A moment clicked on the calendar: a one-time wake there, on the clock it was clicked on (the reader's).
if (at !== undefined) {
    const local = localInputOf(at);
    form.kind = `once`;
    form.onceAt = local;
    state.schedule.time = local.slice(11, 16);
    state.schedule.days = [new Date(at).getDay()];
    if (zoneLabel(sandboxZone.value, localZone()) !== undefined) {
        form.tz = localZone();
    }
}

/* ---- templates ---- */

const capabilities = computed(() => host().workspace.capabilities());
// Templates needing nothing show always; others once a capability they name is connected.
const recipes = computed(() => availableTemplates(templates, capabilities.value));
const picked = ref<AutomationTemplate | undefined>(undefined);
// The pick, held only while its trigger still matches the draft's.
const template = computed(() => (picked.value !== undefined && triggerKey(picked.value.trigger) === state.triggerKey.value ? picked.value : undefined));
const pickTemplate = (recipe: AutomationTemplate): void => {
    picked.value = recipe;
    loadTemplate(recipe);
};
if (prefill !== undefined) {
    pickTemplate(prefill);
}

/* ---- what is typed, kept while its writer is somewhere else ---- */

// Left unfinished (Back on a phone, another page), the draft is there on return as it stood, open. Put away by its × or
// Cancel, or created, it is gone. Its one secret is never kept: a draft holding that asks before it is left.
const draft = useKeptForm<{ words?: FormWords; template?: string | undefined }>(NEW_AUTOMATION, () => ({}));
const { words: left } = draft.words.value;
if (prefill === undefined && at === undefined && left !== undefined) {
    picked.value = templates.find((each) => each.id === draft.words.value.template);
    state.restore(left);
}
draft.open.value = true;
// The role follows the trigger until it is picked, so on its own it is nobody's change.
const standing = (): string => {
    const words = state.words();
    return JSON.stringify(touched.has(`actsAs`) ? words : { ...words, form: { ...words.form, actsAs: `` } });
};
let opened = left === undefined ? standing() : undefined;
// What an opening settles by itself, in its first tick, is not typed either.
void nextTick(() => (opened = opened === undefined ? undefined : standing()));
const stopKeeping = watch([() => standing(), picked], ([now]) => {
    draft.words.value = now === opened ? {} : { words: state.words(), template: picked.value?.id };
});
const putAway = (): void => {
    stopKeeping();
    draft.clear();
};
const close = (): void => {
    putAway();
    emit(`close`);
};

/* ---- the settings column: the opened automation's own components, writing into this draft ---- */

// The draft as the record it would save, for the components that read one.
const summary = computed<AutomationSummary>(() => ({ ...build(), runs: [] }));
// A change those components make, read back into the form field by field: only what they can change.
const write = (change: AutomationChange): void => {
    const before: Automation = build();
    const next = change(build());
    if (next.actsAs !== before.actsAs) {
        form.actsAs = next.actsAs ?? ``;
        markTouched(`actsAs`);
    }
    if (next.runAs !== before.runAs) {
        form.runAs = next.runAs ?? ``;
    }
    if (next.setup !== before.setup) {
        form.setup = next.setup ?? AUTOMATION_JOB_SETUP;
    }
    form.requireApproval = next.requireApproval === true;
    form.holdForSeconds = next.holdForSeconds ?? 0;
    form.keepSeparate = next.keepSeparate === true;
    form.maxDelayMinutes = next.trigger.kind === `listener` ? next.trigger.maxDelayMinutes : undefined;
    if (next.group !== before.group) {
        form.group = next.group ?? ``;
    }
};
provideDraftWriter(write);

// Who it acts as matters wherever something runs: a new agent, or a check command run with that role's credentials.
const roleShown = computed(() => startsAgent.value || form.condition === `guard`);

/* ---- its head ---- */

const nameInput = ref<HTMLInputElement>();
// Opens on its name: pressing New automation already said what comes next.
onMounted(() => nameInput.value?.focus({ preventScroll: true }));
const nameShown = computed(() => (touched.has(`name`) ? state.nameError.value : undefined));

/* ---- creating it ---- */

const mode = ref<`draft` | `settings`>(`draft`);
const submitError = ref<string | undefined>(undefined);
const shaking = ref(false);
// What still stands between the draft and Create, said in one line beside the press once somebody has pressed it.
const missing = computed(() =>
    [
        state.nameError.value,
        state.promptError.value,
        state.onceError.value,
        state.conditionError.value,
        state.originsError.value,
        state.expiresError.value,
        state.conversationError.value,
        state.memberError.value,
        state.sendersError.value,
        form.kind === `schedule` && state.cronPreview.value !== undefined && `error` in state.cronPreview.value ? state.cronPreview.value.error : undefined,
    ].filter((problem): problem is string => problem !== undefined),
);
const tried = ref(false);
// After creating a webhook or a Visitor chat, the draft stays to hand over what to paste.
const savedId = ref<string | undefined>(undefined);
const savedAutomation = computed(() => automations.value.find((automation) => automation.id === savedId.value));

const submit = async (): Promise<void> => {
    tried.value = true;
    touchAll();
    if (!valid.value) {
        if (state.nameError.value !== undefined) {
            nameInput.value?.focus();
        }
        shaking.value = false;
        void nextTick(() => {
            shaking.value = true;
        });
        return;
    }
    if (save.isPending.value) {
        return;
    }
    submitError.value = undefined;
    try {
        const id = form.id.trim();
        await save.mutateAsync(build());
        putAway();
        if (form.kind === `event` || isVisitorChat.value) {
            savedId.value = id;
            return;
        }
        finish(id);
    } catch (err) {
        submitError.value = err instanceof Error ? err.message : t(`automationRow.couldntSave`);
    }
};
const sendFromField = onSendKey(submit);
// Deferred until Done, not fired at save, or the handoff and the new row would both show the same URL at once.
const finish = (id: string): void => {
    emit(`created`, id);
    emit(`close`);
};

const focusPrompt = (event: MouseEvent): void => {
    if (event.target === event.currentTarget && event.currentTarget instanceof HTMLElement) {
        event.currentTarget.querySelector<HTMLElement>(`[contenteditable="true"], textarea`)?.focus();
    }
};
const promptLabel = computed(() => (effectiveTarget.value === `notify` ? t(`automationDraft.message`) : t(`automationDraft.instructions`)));
const promptPlaceholder = computed(() =>
    effectiveTarget.value === `notify` ? t(`automationFields.notifyPlaceholder`) : t(`automationDraft.instructionsPlaceholder`),
);
</script>

<template>
    <RowGroup :label="t(`automationDraft.newAutomation`)">
        <template #actions>
            <TemplatePicker v-if="recipes.length > 0 && savedId === undefined" :templates="recipes" :picked="template" @pick="pickTemplate" />
            <button type="button" :class="ui.iconButton()" :aria-label="t(`automationDraft.close`)" v-tooltip.top="t(`automationDraft.close`)" @click="close">
                <Icon name="times" class="text-xs" />
            </button>
        </template>

        <LeaveAsk :when="form.turnstileSecret !== `` && savedId === undefined && !save.isPending.value" @leave="form.turnstileSecret = ``" />
        <!-- Open and fixed open: a stray press on its head must not fold away what was typed. -->
        <DisclosureRow class="@container" body="drawer" hit="pair" open disabled>
            <template #lead="{ mark, iconClass }">
                <span class="flex shrink-0 items-center justify-center rounded-md bg-overlay text-muted" :style="{ width: `${mark}px`, height: `${mark}px` }">
                    <Icon :name="TRIGGER_ICON[form.kind]" :class="iconClass" />
                </span>
            </template>
            <!-- Its name and note, written where the row will show them. -->
            <template #title>
                <input
                    ref="nameInput"
                    v-model="form.id"
                    spellcheck="false"
                    autocomplete="off"
                    :placeholder="t(`automationDraft.namePlaceholder`)"
                    :aria-label="t(`automationDraft.name`)"
                    :aria-invalid="nameShown !== undefined"
                    class="field-bare -mx-1 w-full min-w-0 rounded-sm px-1 transition-colors hover:bg-content/5"
                    :class="nameShown ? `text-danger` : ``"
                    @blur="markTouched(`name`)"
                    @keydown.enter.prevent="submit"
                />
            </template>
            <template #description>
                <span v-if="nameShown" class="text-danger">{{ nameShown }}</span>
                <input
                    v-else
                    v-model="form.note"
                    maxlength="200"
                    :placeholder="t(`automationDraft.notePlaceholder`)"
                    :aria-label="t(`automationDraft.note`)"
                    class="field-bare -mx-1 w-full min-w-0 rounded-sm px-1 text-xs text-muted transition-colors hover:bg-content/5"
                    @keydown="sendFromField"
                />
            </template>

            <template #below>
                <!-- The handoff: what creating a webhook or a Visitor chat does not finish by itself. -->
                <div v-if="savedId !== undefined" class="flex flex-col gap-3 pr-3">
                    <p class="text-sm text-content">
                        <Icon name="check-circle" class="mr-1.5 text-success" />{{
                            savedAutomation && isChat(savedAutomation) ? t(`automationComposer.visitorChatCreatedDrop`) : t(`automationComposer.automationCreatedWireUp`)
                        }}
                    </p>
                    <!-- A Visitor chat's snippet, and whether a site has loaded it yet, are its own extension's panel. -->
                    <template v-if="savedAutomation && isChat(savedAutomation)">
                        <Button
                            tier="boring"
                            class="self-start"
                            :label="t(`automationComposer.showEmbedCode`)"
                            @click="openVisitorChatInstall(savedAutomation.id).catch(() => (submitError = t(`automationsView.visitorChatOff`)))"
                        >
                            <template #icon><Icon name="globe" /></template>
                        </Button>
                        <p class="text-xs text-muted">
                            {{ t(`automationComposer.pasteBefore`) }} <span class="font-mono">&lt;/body&gt;</span> {{ t(`automationComposer.onAnyPageListed`) }}
                        </p>
                    </template>
                    <div v-else-if="savedAutomation" class="flex items-center gap-2 rounded-md border border-line bg-canvas px-3 py-2">
                        <code class="min-w-0 flex-1 break-all font-mono text-2xs text-content">{{ webhookUrl(savedAutomation) }}</code>
                        <CopyButton :text="webhookUrl(savedAutomation) ?? ``" :aria-label="t(`automationComposer.copyWebhookUrl`, { id: savedAutomation.id })" />
                    </div>
                    <p v-if="!(savedAutomation && isChat(savedAutomation))" class="text-xs text-muted">{{ template?.setup ?? t(`automationComposer.anyExternalSystemWake`) }}</p>
                    <Button tier="accent" class="self-end" :label="t(`automationComposer.done`)" @click="finish(savedId ?? ``)" />
                </div>

                <!-- Ctrl+Enter (⌘+Enter) in any field below, the prompt's included, is Create's. -->
                <div v-else class="flex flex-col gap-6 pr-3" @keydown="sendFromField">
                    <Notice v-if="submitError" :of="noticeOf(submitError)" />

                    <!-- The full form, for what has no value of its own on the draft (a listener's people, its tools):
                         the same draft, with its way back and its Create at its top. -->
                    <template v-if="mode === `settings`">
                        <div class="flex items-center justify-between gap-2">
                            <Button size="small" tier="quiet" :label="t(`automationDraft.back`)" @click="mode = `draft`">
                                <template #icon><Icon name="chevron-left" /></template>
                            </Button>
                            <Button tier="accent" size="small" :label="t(`automationDraft.create`)" :loading="save.isPending.value" @click="submit" />
                        </div>
                        <AutomationFields :state="state" :recipe-note="template?.title" />
                    </template>

                    <!-- Settings beside the document with room, above it without, as an opened automation has them. -->
                    <div v-else class="flex flex-col gap-6 @3xl:flex-row @3xl:gap-8">
                        <dl class="flex flex-col gap-2 @3xl:order-last @3xl:w-1/3 @3xl:shrink-0 @3xl:border-l border-line-subtle @3xl:pl-6">
                            <!-- The page's grammar in its order: when it acts, what runs, how long. What a trigger fixes is said, not asked. -->
                            <WhenProperty :state="state" />
                            <ReactsProperty :automation="summary" :listener-sources="listenerSources" />
                            <ThenProperty v-if="targetsOffered" :state="state" />
                            <PropertyRow v-else :label="t(`axes.runs`)">
                                <span :class="FIXED_VALUE" class="text-sm text-content">{{ t(`axes.agent`) }}</span>
                            </PropertyRow>
                            <EndsProperty v-if="retireOffered" :state="state" />
                            <PropertyRow v-else :label="t(`axes.lasts`)">
                                <span :class="FIXED_VALUE" class="text-sm text-content">{{ t(`axes.once`) }}</span>
                            </PropertyRow>
                            <ServiceProperty v-if="startsAgent" :automation="summary" />
                            <RoleProperty v-if="roleShown" :automation="summary" />
                            <RungProperty v-if="startsAgent" :automation="summary" />
                            <GateProperty :automation="summary" />
                            <WorkProperty v-if="startsAgent" :automation="summary" />
                            <GroupProperty :automation="summary" />
                        </dl>

                        <div class="flex min-w-0 flex-1 flex-col gap-6">
                            <!-- What it is told, written in the type it will be read in, with no box around it. -->
                            <Section :label="promptLabel">
                                <!-- The whole block takes the caret, not only its first line: an empty document is one line tall. -->
                                <div class="-mx-2 min-h-16 cursor-text rounded-md px-2 py-1 transition-colors hover:bg-content/5" @click="focusPrompt">
                                    <MarkdownDocument
                                        v-model="form.prompt"
                                        editable
                                        save="none"
                                        frame="none"
                                        :placeholder="promptPlaceholder"
                                        :label="promptLabel"
                                    />
                                </div>
                                <p v-if="touched.has(`prompt`) && state.promptError.value" class="mt-1 text-xs text-danger">{{ state.promptError.value }}</p>
                                <p v-else-if="state.staleStarter.value" class="mt-1 flex flex-wrap items-baseline gap-x-1.5 text-xs text-warning">
                                    <span>{{
                                        t(`automationFields.sStarterSendsDifferent`, { label: state.staleStarter.value.label, label2: state.listenerSource.value.label })
                                    }}</span>
                                    <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="state.applyStarter">
                                        {{ t(`automationFields.useStarter`, { label: state.listenerSource.value.label }) }}
                                    </button>
                                </p>
                            </Section>
                            <Section v-if="isVisitorChat" :label="t(`automationDraft.site`)">
                                <VisitorChatFields :state="state" />
                            </Section>
                            <Section :label="t(`automationDraft.check`)">
                                <ConditionFields :state="state" />
                            </Section>
                        </div>
                    </div>

                    <div
                        class="flex flex-wrap items-center gap-2 border-t border-line-subtle pt-3"
                        :class="shaking ? `ui-shake` : ``"
                        @animationend="shaking = false"
                    >
                        <Button v-if="mode === `draft`" size="small" tier="quiet" :label="t(`automationDraft.allSettings`)" @click="mode = `settings`">
                            <template #icon><Icon name="sliders-h" /></template>
                        </Button>
                        <span class="min-w-0 flex-1 text-xs text-danger" aria-live="polite">{{
                            tried ? missing.join(` `) : ``
                        }}</span>
                        <Button size="small" tier="quiet" :label="t(`automationDraft.cancel`)" @click="close" />
                        <Button size="small" tier="accent" :label="t(`automationDraft.create`)" :loading="save.isPending.value" @click="submit">
                            <template #icon><Icon name="check" /></template>
                        </Button>
                    </div>
                </div>
            </template>
        </DisclosureRow>
    </RowGroup>
</template>
