<!-- A tile's form, drawn wherever it is open: under the new connection's row, inside a connection's own row, or as a
     one-per-sandbox tile's whole page. Its buttons close it at the foot of its own content, never stuck over it. -->
<script setup lang="ts">
import type { CapabilityCatalogEntry, AddCapabilityInput } from "@intentic/capability-catalog";
import type { CapabilityField } from "@intentic/extension-manifest";
import { isPeerKind } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { REVIEW_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { type AgentRunChoice, Button, LeaveAsk, Notice, type NoticeModel, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, useTemplateRef, watch } from "vue";
import { startAgent } from "../../../models/fleet/agentActions";
import StartAgentButton from "../../../parts/fleet/StartAgentButton.vue";
import { entryGuide } from "../../../models/capabilities/catalogCopy";
import { guideTokenUrl } from "../../../models/capabilities/credentialGuide";
import { advancedLabel, inlineField, submitAnywayWord, submitWord } from "../../../models/capabilities/form";
import CapabilityFieldRow from "../../../parts/capabilities/CapabilityFieldRow.vue";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";
import ConnectRunSteps from "../../../parts/capabilities/ConnectRunSteps.vue";
import FieldHint from "../../../parts/capabilities/FieldHint.vue";
import HubTakeOffer from "../../../parts/sandbox/HubTakeOffer.vue";
import type { HubWant } from "@intentic/sandbox-contract/schemas/connection-hub";
import { addsByItself, type CapabilityForm, takenNameWords } from "../capabilityForm";
import { type FormSlotContext, slotsOf } from "../kinds/kindSlots";
import type { useCapabilityProbe } from "../capabilityProbe";
import type { useCapabilitySubmit } from "../capabilitySubmit";
import { auditPrompt } from "../model/audit";
import type { useFieldStandIns } from "../model/fieldStandIns";
import { picksVersion } from "../model/refs";
import CapabilityEffects from "./CapabilityEffects.vue";
import FieldStandIn from "./FieldStandIn.vue";
import GitRefField from "./GitRefField.vue";

const t = useT();

const {
    entry,
    editing,
    sole,
    form,
    probe,
    standIns,
    saving,
    hosted = false,
    save,
    cancellable = false,
    held = false,
    running,
} = defineProps<{
    entry: CapabilityCatalogEntry;
    /** The connection the form is over; undefined while it adds one. */
    editing: CapabilitySummary | undefined;
    /** A one-per-sandbox tile's one connection, which the fleet's Allow writes over. */
    sole?: CapabilitySummary | undefined;
    /** Every tile, for naming the one that already holds a taken name. */
    entries: readonly CapabilityCatalogEntry[];
    form: CapabilityForm;
    probe: ReturnType<typeof useCapabilityProbe>;
    standIns: ReturnType<typeof useFieldStandIns>;
    saving: ReturnType<typeof useCapabilitySubmit>;
    /** The fleet's Allow writes the card itself, with the page's add. */
    save: (input: AddCapabilityInput) => Promise<void>;
    hosted?: boolean;
    /** Why the scan badged this tile, while the form adds or edits its connection. */
    recommendation?: CapabilityRecommendation | undefined;
    dismissing?: boolean;
    /** Saved on the owner's computer from another sandbox: taken from there instead of filled in. */
    hubWant?: HubWant | undefined;
    /** There is a list to go back to, so Cancel closes this form's row. */
    cancellable?: boolean;
    /** Its connection is being taken away: nothing in the form is worth changing, and nothing in it can be pressed. */
    held?: boolean;
    /** A save on it that was pressed elsewhere (the page opened again mid-way), drawn as its steps in the form's place. */
    running?: ConnectRun | undefined;
}>();

// `notice` carries null when the part that raised one takes it back.
const emit = defineEmits<{ notice: [NoticeModel | null]; dismiss: []; cancel: [] }>();

// Stable for the page's life: each is one ref the page created once, so taking them out of the composable keeps them live.
const { name, nameEdited, savedName, namePreview, nameHeld, nameProblem, values, attempted, shaking, pasteNotes, advancedOpen } = form;
const { probeResult, finishName, finishField, onFieldInput, onFieldPaste, fieldAlarm, fieldQuiet, fieldChecked, fieldUrlFix, applyUrlFix } = form;
const { fieldConfSummary, fieldPlaceholder, fieldHeld, forgetHeld, mainFields, advancedFields, versionToken, formSummary } = form;
const { auditable, updateFrom, submitLabel, changed, unsaved, liveEffects } = form;
const { probing, canProbe, runProbe, failure: probeFailure } = probe;
const { submit, submitting, run, locking, failedHere, refused, meter } = saving;

// What a field's row draws and answers with, the same for a main field and one behind Advanced.
const fieldRow = (field: CapabilityField) => ({
    field,
    values,
    inline: inlineField(field),
    placeholder: fieldPlaceholder(field),
    alarm: fieldAlarm(field),
    quiet: fieldQuiet(field),
    checked: fieldChecked(field),
    urlFix: fieldUrlFix(field),
    note: pasteNotes[field.key],
    summary: fieldConfSummary(field),
    held: fieldHeld(field),
    onEdited: () => onFieldInput(field),
    onPasted: (event: ClipboardEvent) => onFieldPaste(field, event),
    onLeft: () => finishField(field),
    onFix: () => applyUrlFix(field),
    onForget: () => forgetHeld(field),
});

// A card with a press of its own (a pairing, Allow) shows the by-hand Connect only once that way is taken.
const byItself = computed(() => addsByItself(entry, editing, advancedOpen.value, values));

// The parts the tile's kind adds to its form, drawn with what they act on.
const parts = computed(() => {
    const slots = slotsOf(entry.kind);
    const context: FormSlotContext = { entry, editing, sole, form, save, submit, hosted, notice: (notice) => emit(`notice`, notice) };
    return {
        lead: slots.formLead?.(context),
        addLead: slots.addLead?.(context),
        extra: slots.formExtra?.(context),
        fields: slots.formFields?.(context),
        tail: slots.formTail?.(context),
    };
});

// Has an agent read the pinned code, or what an update changes, before the install is approved.
const startAudit = (on: AgentRunChoice | undefined): void => void startAgent(auditPrompt(name.value, values, updateFrom.value), undefined, on);

// An open connection that works and is as it was stored has nothing to save: the press comes once a value changes, or
// when the connection is not working, where saving it again is how it is retried.
// A computer, a browser or a phone that is away is not brought back by saving it: its row's Reconnect is the way.
const waitsOnPeer = computed(() => isPeerKind(entry.kind) && editing?.status.state === `pending`);
const offersSave = computed(() => editing === undefined || changed.value || (editing.status.state !== `active` && !waitsOnPeer.value));
// Cancel throws away what was typed: offered by a new connection's row, and by an open one once something changed.
const offersCancel = computed(() => cancellable && (editing === undefined || changed.value));
// A test is of what is stored: once an answer changed, the save asks the service itself.
const offersTest = computed(() => canProbe.value && !changed.value);
// After a failed save, the same press is a second go at it, until an answer changes.
const pressLabel = computed(() => (failedHere.value === undefined ? submitLabel.value : submitWord(entry.kind, `again`)));

// What the reader is told under the form, one thing at a time: why the save did not go through, else what a test said.
const answer = computed<NoticeModel | undefined>(() => {
    if (failedHere.value !== undefined || probeFailure.value !== undefined) {
        return failedHere.value ?? probeFailure.value;
    }
    const said = probeResult.value;
    if (said === undefined) {
        return undefined;
    }
    return { tone: said.ok ? `success` : said.checked ? `danger` : `info`, title: said.message };
});

const cancel = (): void => {
    form.reseed();
    emit(`cancel`);
};

// The answer comes between the last field and the buttons, which on a short window it would push out of sight, the way on
// ("Try again") with them.
const foot = useTemplateRef<HTMLElement>(`foot`);
watch(
    () => (locking.value ? undefined : answer.value),
    (said) => {
        if (said !== undefined) {
            foot.value?.scrollIntoView?.({ block: `nearest` });
        }
    },
    { flush: `post` },
);

// Where the credential is made, beside the box that takes it: wherever the side column that leads with it is not there,
// on a narrow pane and over a connection that exists.
const credentialBox = computed(() => mainFields(entry).find((field) => field.secret === true)?.key);
const credentialLink = computed(() => {
    const url = guideTokenUrl(entry, values);
    return url === undefined ? undefined : { url, narrow: editing === undefined, label: entryGuide(entry)?.linkLabel ?? t(`capabilities.credentialGuide.createToken`) };
});
</script>

<template>
    <!-- A save this form did not press: its steps, with no boxes to misread as what it is saving. -->
    <ConnectRunSteps v-if="running" :run="running" :meter="meter" />
    <form v-else class="flex flex-col gap-3" :aria-busy="locking" @submit.prevent="submit()">
        <!-- A connection's form holds passwords and tokens, so nothing of it is kept: leaving it filled in asks. -->
        <LeaveAsk :when="unsaved && !locking && !held" @leave="form.reseed()" />
        <!-- Everything answered here is held while it is being saved: a box that still takes typing says the save will
             take it too. -->
        <fieldset :disabled="locking || held" class="flex min-w-0 flex-col gap-3 transition-opacity" :class="locking || held ? 'opacity-60' : ''">
            <!-- What a new connection adds to the sandbox is read before the press that adds it: beside the form where there is
                 room for it, else here, over whichever press that is. -->
            <CapabilityEffects v-if="editing === undefined && byItself" inline :effects="liveEffects" class="@3xl:hidden" />
            <!-- What the tile's kind leads its form with (kindSlots.ts): FortiClient's own file to fill it from, the fleet's
                 Allow. Keyed on the tile so switching tiles clears it. -->
            <component v-if="parts.lead" :is="parts.lead.is" :key="entry.id" v-bind="parts.lead.props" />
            <!-- Ways to fill a new connection's form by doing rather than typing: each fills the fields below it (a linked
                 sandbox's pairing, a plugin registry's browse). -->
            <template v-if="editing === undefined">
                <component v-if="parts.addLead" :is="parts.addLead.is" :key="entry.id" v-bind="parts.addLead.props" />
                <HubTakeOffer v-if="hubWant" :want="hubWant" />
            </template>

            <!-- No name box while editing or on a singleton tile: renaming moves state a form can't (the row's Rename), so a
                 second box here would be a lossy shortcut for it. -->
            <label v-if="!entry.singleton && editing === undefined" class="ui-field">
                <span class="ui-field-label">
                    {{ t(`shared.name`) }}
                    <FieldHint :label="t(`shared.name`)" :text="t(`capabilities.capabilities.whatAgentCallConnection`)" />
                </span>
                <input
                    v-model="name"
                    autocapitalize="off"
                    autocorrect="off"
                    spellcheck="false"
                    placeholder="my-tool"
                    :class="[ui.input(), nameHeld.taken || (attempted && nameProblem) ? 'ui-field-error-box' : '']"
                    @input="nameEdited = true"
                    @blur="finishName"
                />
                <!-- A taken name is refused, not saved over, whichever tile holds it: this form holds the tile's defaults, which
                     would overwrite a live connection's settings (or its kind and platform). -->
                <span v-if="nameHeld.taken" class="ui-field-error">
                    <Icon name="exclamation-triangle" class="text-2xs" />
                    {{ takenNameWords(savedName, nameHeld, entries) }}
                </span>
                <span v-else-if="attempted && nameProblem" class="ui-field-error">
                    <Icon name="exclamation-triangle" class="text-2xs" />
                    {{ nameProblem }}
                </span>
                <!-- Shows the repair (spaces/punctuation to hyphens) rather than applying it silently; blur commits it. -->
                <span v-else-if="namePreview" class="mt-1 flex items-center gap-1 text-2xs text-muted">
                    <Icon name="check" class="text-2xs text-success" />
                    {{ t(`capabilities.capabilities.saved`) }} <span class="font-mono text-content">{{ namePreview }}</span>
                </span>
            </label>

            <!-- What the tile's kind adds before its fields: a hosted machine's GPU note. -->
            <component v-if="parts.extra" :is="parts.extra.is" v-bind="parts.extra.props" />
            <!-- A kind that draws its own fields (a computer's switches, in groups) in place of the plain list. -->
            <component v-if="parts.fields" :is="parts.fields.is" v-bind="parts.fields.props" />
            <!-- Main fields first, rarely-changed ones folded behind Advanced. -->
            <template v-for="field in parts.fields ? [] : mainFields(entry)" :key="field.key">
                <!-- An extension pins a commit, so that box is answered from the repository rather than typed into. -->
                <GitRefField
                    v-if="picksVersion(entry, field)"
                    :field="field"
                    :values="values"
                    :url="values['url'] ?? ''"
                    :token="versionToken"
                    :keeping="editing?.id"
                    :alarm="fieldAlarm(field)"
                    @left="finishField(field)"
                />
                <!-- A box answered by doing rather than typing: a key, a sign-in, the card a repository is read with. -->
                <FieldStandIn v-else-if="standIns.of(field)" v-bind="standIns.of(field)!" @left="finishField(field)" @paste="standIns.paste()" />
                <CapabilityFieldRow v-else v-bind="fieldRow(field)" :link="field.key === credentialBox ? credentialLink : undefined" />
            </template>
            <!-- What the tile's kind adds after them, saved on its own: whether an endpoint's models call tools. -->
            <component v-if="parts.tail" :is="parts.tail.is" v-bind="parts.tail.props" />
            <template v-if="advancedFields(entry).length > 0">
                <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="advancedOpen = !advancedOpen">
                    <Icon :name="advancedOpen ? 'chevron-down' : 'chevron-right'" class="text-2xs" />
                    {{ advancedLabel(entry) }}
                </button>
                <template v-if="advancedOpen">
                    <CapabilityFieldRow v-for="field in advancedFields(entry)" :key="field.key" v-bind="fieldRow(field)" />
                </template>
            </template>
            <!-- The sentence the answers add up to, computed live so it matches what submit actually agrees to. -->
            <p v-if="formSummary" class="flex items-start gap-2 text-xs text-muted">
                <Icon name="info-circle" class="shrink-0 text-2xs text-subtle" />
                {{ formSummary }}
            </p>

            <!-- Why the grid badged this one: the claim plus the evidence that produced it, which "Not needed" dismisses. -->
            <Notice v-if="recommendation" tone="info">
                <div class="flex items-start gap-3">
                    <div class="min-w-0 flex-1">
                        <div>{{ t(`capabilities.capabilities.recommended`, { reason: recommendation.reason }) }}</div>
                        <div class="mt-0.5 truncate font-mono text-2xs text-subtle">{{ recommendation.evidence }}</div>
                    </div>
                    <Button :label="t(`capabilities.capabilities.notNeeded`)" size="small" tier="quiet" :loading="dismissing" @click="emit(`dismiss`)" />
                </div>
            </Notice>

            <CapabilityEffects v-if="editing === undefined && !byItself" inline :effects="liveEffects" class="@3xl:hidden" />
        </fieldset>

        <!-- Why it did not go through, or what a test said, right over the press it came from. -->
        <Notice v-if="answer && !locking" :of="answer" class="ui-enter" />

        <!-- The press becomes what it started: the steps stand where the buttons were until it lands or fails. -->
        <ConnectRunSteps v-if="locking && run" :run="run" :meter="meter" class="pt-1" />
        <!-- The form's last line, after everything it acts on, so nothing it holds is ever under it. -->
        <div
            v-else-if="!held && !byItself"
            ref="foot"
            :class="['flex scroll-mb-4 flex-wrap items-center justify-end gap-2 pt-1', shaking ? 'ui-shake' : '']"
            @animationend="shaking = false"
        >
            <!-- The read sits beside the approval, since that's when it matters. -->
            <StartAgentButton
                v-if="auditable"
                class="-ml-3 mr-auto"
                :job="REVIEW_JOB"
                tier="quiet"
                :label="updateFrom !== undefined ? t(`capabilities.capabilities.agentReadWhatChanged`) : t(`capabilities.capabilities.agentReadFirstWhat`)"
                @run="startAudit"
            />
            <Button v-if="offersCancel" :label="t(`ui.action.cancel`)" size="small" tier="quiet" @click="cancel" />
            <!-- Asks the service whether a stored connection still works; a new one is asked about by the press that adds it. -->
            <Button v-if="offersTest" :label="t(`capabilities.capabilities.test`)" size="small" tier="boring" :loading="probing" @click="runProbe">
                <template #icon><Icon name="wave-pulse" /></template>
            </Button>
            <!-- The service said no to exactly these answers: saving them is still the reader's call (a token whose service
                 is down, an address only reachable later). -->
            <Button v-if="refused" :label="submitAnywayWord(editing !== undefined)" size="small" tier="boring" @click="submit({ anyway: true })" />
            <!-- Held while another of this tile's connections is being saved: the sandbox takes one at a time. -->
            <Button v-if="offersSave" tier="accent" type="submit" size="small" :label="pressLabel" :disabled="submitting">
                <template #icon><Icon :name="failedHere ? 'refresh' : 'check'" /></template>
            </Button>
        </div>
    </form>
</template>
