<!-- The chat picker's footer: who serves one conversation's next turn, and how it runs. The picked one's, or, where a new chat starts on several models, the start whose settings are being picked (StartChips). -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { computed } from "vue";
import { useT } from "@intentic/ui/i18n";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import { useTier } from "../../../client/sandbox/useTier";
import { here, page } from "../../../lib/routes/links";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { loopRowShown, offeredLoops } from "../../../models/providers/offeredLoops";
import { type RunSettingsPatch, usePickerRunSettings } from "../../../models/providers/pickerRunSettings";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import PickerAccounts from "../accounts/PickerAccounts.vue";
import PickerStatus from "../accounts/PickerStatus.vue";
import { usePickerAccounts } from "../accounts/pickerAccounts";
import ComputerPickerFooter from "./computer/ComputerPickerFooter.vue";
import PickerFooter from "./PickerFooter.vue";
import PickerRunSettings from "./run-settings/PickerRunSettings.vue";

const t = useT();
const { canShip } = useTier();

const emit = defineEmits<{ selected: [] }>();
const { conversation, effortRow = false } = defineProps<{
    conversation: Conversation;
    /** Whether the effort is picked here: only where the composer's own meter does not speak for this conversation. */
    effortRow?: boolean;
}>();

// Destructured once; every host remounts this component (v-if, a key) rather than swapping the prop in place.
const { provider, harness, model, thinking, fast, effort, account, auto } = conversation.selection;
const { fastMode, box, activeModel } = conversation;
const { streaming, generating, unspent } = conversation.turn;
// A live turn keeps what it runs on from the moment anything of it is sent; until then a pick here is that turn's own.
const underway = computed(() => streaming.value && !unspent.value);
const { pendingPlanMessage } = conversation.transcript;

// Whether the account rows draw for this provider, and a refusal no row carries; needed before the footer renders its own padding.
const { hasContent: listed, unplacedRefusal } = usePickerAccounts(provider, harness, model);

/* THE TWO CHIPS ARE THE SHARED CONTROL (PickerRunSettings): the same questions about the same model. */
const { hasContent: runSettingsShown } = usePickerRunSettings(provider, model, harness, thinking, effort, effortRow);

// One patch per press, straight through to the conversation: settings of the next turn, so the panel stays
// open. Effort cannot arrive while the meter row is off, and is bound anyway so the two can never disagree.
const applyRun = (patch: RunSettingsPatch): void => {
    if (patch.effort !== undefined) {
        conversation.selection.apply({ kind: `setEffort`, effort: patch.effort });
    }
    if (patch.thinking !== undefined) {
        conversation.selection.apply({ kind: `setThinking`, thinking: patch.thinking });
    }
    if (patch.fast !== undefined) {
        conversation.selection.apply({ kind: `setFast`, fast: patch.fast });
    }
};

// Hidden, not inert: another box's account pays for nothing; the model list stays since it isn't box-scoped. Under
// Auto they are hidden for a second reason — the account is part of what the reading chooses, so offering one here
// would be a control over a decision not yet made.
const accountsHere = computed(() => box.value === undefined && !auto.value);
const accountsShown = computed(() => listed.value && accountsHere.value);

// A pick made while a turn is live is for the next one: the sandbox has no way to move a running turn to another model,
// and a turn parked on a card (a plan's Approve included) carries on where it is. Said before the press, since nothing
// on screen changes after it: the logo is the same for every model of a provider. Named by what this window sent the
// turn on, else what the turn reported.
const liveTurnNote = computed<string | undefined>(() => {
    if (!underway.value) {
        return undefined;
    }
    const running = conversation.selection.sentModel.value ?? activeModel.value ?? undefined;
    const label = running === undefined || running === `` ? undefined : modelLabelFor(provider.value, running);
    if (pendingPlanMessage.value !== undefined) {
        return label === undefined ? t(`chat.chatModelPicker.planKeepsItsModel`) : t(`chat.chatModelPicker.planKeepsModel`, { model: label });
    }
    return label === undefined ? t(`chat.chatModelPicker.turnKeepsItsModel`) : t(`chat.chatModelPicker.turnKeepsModel`, { model: label });
});

// The harness row: a choice where the account block is this chat's to set, and where it is not (another box's session),
// still the loop's name with what it can't do and what its vendor says, since those decide whether to send at all.
const loopChoosable = computed(() => box.value === undefined);
const runShown = computed(
    () => !auto.value && (runSettingsShown.value || loopRowShown(provider.value, offeredLoops(provider.value), harness.value, loopChoosable.value)),
);

// Sentence per reason the harness can give; an unrecognized one still shows the raw word verbatim.
// Built when read, so a switched language reaches it.
const fastModeReasons = (): Record<string, string> => ({
    free: t(`chat.chatModelPicker.fastNeedsPaidPlan`),
    preference: t(`chat.chatModelPicker.fastSwitchedOff`),
    extra_usage_disabled: t(`chat.chatModelPicker.fastNeedsExtraUsage`),
    model_not_allowed: t(`chat.chatModelPicker.fastModelNotAllowed`),
    not_first_party: t(`chat.chatModelPicker.fastNotFirstParty`),
    disabled_by_env: t(`chat.chatModelPicker.fastDisabledByEnv`),
    sdk_opt_in_required: t(`chat.chatModelPicker.fastHarnessDeclined`),
    network_error: t(`chat.chatModelPicker.fastNetworkError`),
    pending: t(`chat.chatModelPicker.fastPending`),
});

// Shown only when the answer disagrees with the ask: cooldown, a refusal with reason, or served without asking.
const fastSpeedNotice = computed<string | undefined>(() => {
    const state = fastMode.value;
    if (state === undefined) {
        return undefined;
    }
    if (state.state === `cooldown`) {
        return t(`chat.chatModelPicker.fastCooldown`);
    }
    if (state.state === `on`) {
        return fast.value ? undefined : t(`chat.chatModelPicker.fastByDefault`);
    }
    if (!fast.value) {
        return undefined;
    }
    return state.reason === undefined
        ? t(`chat.chatModelPicker.ranStandard`)
        : (fastModeReasons()[state.reason] ?? t(`chat.chatModelPicker.ranStandardBecause`, { reason: state.reason }));
});

// Whether the footer earns its own border and padding; prevents a rule drawn above an otherwise-empty footer.
// Under Auto everything below the explanation describes the model the chat would fall back to, not the one it will
// run: drawing accounts, effort and this runtime's limits there would be answering questions about the wrong model.
const footerVisible = computed(() =>
    auto.value || liveTurnNote.value !== undefined
        ? true
        : accountsShown.value || (accountsHere.value && unplacedRefusal.value !== undefined) || runShown.value,
);
</script>

<template>
    <!-- This computer's: the harness's own sign-in, and a live turn's note. -->
    <ComputerPickerFooter v-if="computerAgents" :provider="provider" :note="liveTurnNote" />
    <!-- Session controls with no place in the shared list: who serves the turn, extended thinking, fast speed, and this runtime's limits. -->
    <PickerFooter v-else-if="footerVisible">
        <!-- What Auto is about to do, said where it was switched on: a mode that changes the model owes an explanation before it does, not after. -->
        <div v-if="auto" class="flex flex-col gap-1 py-2">
            <span class="text-2xs text-subtle">{{ t(`chat.chatModelPicker.autoArmed`) }}</span>
            <!-- The one part of Auto a sandbox configures: which model does the reading; a maintainer's page to open. -->
            <RouterLink v-if="canShip" :to="here(page.sandboxSettings(`agent`, { hash: `models` }))" :class="ui.textButton({ size: `xs`, flush: true })" @click="emit(`selected`)">
                {{ t(`chat.chatModelPicker.chooseWhichModelReads`) }}
            </RouterLink>
        </div>

        <!-- THE STATUS LINE: the account rows' group header, and every message this footer has at its end: a live turn (whose
             model it finishes on), a refusal no row carries. Never a paragraph above or below the rows. -->
        <PickerStatus v-if="!auto" :provider="provider" :harness="harness" :model="model" :note="liveTurnNote" :accounts="accountsHere" />

        <!-- THE ROWS: who pays, shared with the shell's own picker. Ticks the account the chat is on. -->
        <PickerAccounts
            v-if="accountsShown"
            :provider="provider"
            :harness="harness"
            :model="model"
            :account="account"
            :accounts-locked="generating && underway"
            :provider-locked="underway"
            @select-account="conversation.selection.apply({ kind: `selectAccount`, account: $event })"
            @select-credential="(pick, named) => conversation.selection.apply({ kind: `selectModel`, pick, account: named })"
        />

        <!-- THE TOOLBAR: how it runs, under its own rule whenever anything stands above it. The harness locks once a turn
             streams, since switching it retires the session the turn runs in. -->
        <PickerRunSettings
            v-if="runShown"
            :provider="provider"
            :model="model"
            :harness="harness"
            :effort="effort"
            :thinking="thinking"
            :fast="fast"
            :effort-row="effortRow"
            :loop-choosable="loopChoosable"
            :loop-locked="underway"
            :fast-notice="fastSpeedNotice"
            @update="applyRun($event)"
            @select-harness="conversation.selection.apply({ kind: `selectHarness`, harness: $event })"
        />
    </PickerFooter>
</template>
