<script setup lang="ts">
import { HANDOFF_MODES, type LimitHandoff } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { type KeepWarmSettings, KeepWarmSettingsSchema, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { LimitPolicy, MemoryKillPolicy, RetryPolicy, RoomPolicy, TurnBreak, TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { Notice, Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import ToggleSwitch from "primevue/toggleswitch";
import { computed } from "vue";
import { breakAnswers, breakLabel } from "../../../../models/conversations/endings/turnBreak";
import { handoffLabel } from "../../../../models/conversations/endings/handoffChoice";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { useT } from "@intentic/ui/i18n";
import { clampCount, numberSetting } from "../models/numberInputs";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";

// The standing answer to each ending's one question, in the same words the chat asks it in (models/conversations/endings/turnBreak.ts).
// One answer per row, never a set of switches over the same wall: two independent booleans over a spent allowance
// spelled a fourth posture ("move, else hold") nobody would choose, and left every surface guessing which of them was
// the one in force. Every ending that ran something starts at `wait`: a re-run spends the owner's allowance on a turn
// already sent once. Low memory starts at `resend`: nothing ran, so sending it once there is room spends nothing twice.
// Simple is those questions and the restart switch, one answer each, which is what a reader comes here to set; Advanced
// adds the tuning behind them (how a held turn is carried and the token lines that suggest it, the turn cap for loops the
// sandbox drives) and the two automation ceilings. A search answer naming one of those rows opens Advanced (detailLevel.ts).

const t = useT();
const level = useDetailLevel(`turn-breaks`, [`agent-turn-handoff`, `agent-turn-cap`, `agent-failing-automation`, `agent-automation-threads`]);
const advanced = computed(() => level.value === `advanced`);

const { settings, patch, refusal } = useSandboxSettings();
// Keep-warm's rows save through a second instance, so a refused write is said under keep-warm, not the turn breaks.
const { patch: patchWarm, refusal: keepWarmRefusal } = useSandboxSettings();

// Built in a computed, not a table at import: `t` reads the active language when it is CALLED.
const rowsFor = (ending: TurnBreak) =>
    computed(() =>
        breakAnswers(ending).map((answer) => ({ label: answer.label, value: answer.value, title: { title: answer.label, note: answer.brief } })),
    );
const limitRows = rowsFor(`limit`);
const outageRows = rowsFor(`outage`);
const stoppedRows = rowsFor(`stopped`);
const memoryRows = rowsFor(`memory`);
const memoryKillRows = rowsFor(`memoryKill`);

const limitPolicy = computed<TurnBreakPolicy>({
    get: () => settings.value?.limitPolicy ?? `wait`,
    set: (value) => patch({ limitPolicy: value as LimitPolicy }),
});
const outagePolicy = computed<TurnBreakPolicy>({
    get: () => settings.value?.outagePolicy ?? `wait`,
    set: (value) => patch({ outagePolicy: value as RetryPolicy }),
});
const stopPolicy = computed<TurnBreakPolicy>({
    get: () => settings.value?.stopPolicy ?? `wait`,
    set: (value) => patch({ stopPolicy: value as RetryPolicy }),
});
const memoryPolicy = computed<TurnBreakPolicy>({
    get: () => settings.value?.memoryPolicy ?? `resend`,
    set: (value) => patch({ memoryPolicy: value as RoomPolicy }),
});
const memoryKillPolicy = computed<TurnBreakPolicy>({
    get: () => settings.value?.memoryKillPolicy ?? `resume`,
    // SAFETY: the control offers memoryKillRows alone, TURN_BREAK_POLICIES.memoryKill's two answers, both MemoryKillPolicy.
    set: (value) => patch({ memoryKillPolicy: value as MemoryKillPolicy }),
});

// How a turn a spent allowance held continues once its cache is cold (models/conversations/endings/handoffChoice.ts): the chat's card asks
// each time and preselects this, and a booked send (a move, a resend at the reset) uses it unless someone picked there.
const handoffRows = computed(() => [
    {
        label: t(`sandbox.agentRecovery.handoffSuggested`),
        value: `suggested` as LimitHandoff,
        title: { title: t(`sandbox.agentRecovery.handoffSuggested`), note: t(`sandbox.agentRecovery.handoffSuggestedBrief`) },
    },
    ...HANDOFF_MODES.map((mode) => ({
        label: handoffLabel(mode),
        value: mode as LimitHandoff,
        title: { title: handoffLabel(mode), note: t(`chat.handoffChoice.${mode}Brief`) },
    })),
]);
const limitHandoff = computed<LimitHandoff>({
    get: () => settings.value?.limitHandoff ?? `suggested`,
    set: (value) => patch({ limitHandoff: value }),
});

// The suggestion's two lines. 0 is a real value (never suggest carrying, always suggest a summary); an emptied field
// clamps to the bound rather than falling back to the saved number, and the input is written back so a refused value
// doesn't linger.
const setTokens =
    (key: `limitMoveCarryUnder` | `handoffSummaryOver`) =>
    (event: Event): void => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) {
            return;
        }
        const value = clampCount(Number(input.value) || 0, numberSetting(SandboxSettingsSchema.shape[key]));
        input.value = String(value);
        patch({ [key]: value });
    };
const setLimitMoveCarryUnder = setTokens(`limitMoveCarryUnder`);
const setHandoffSummaryOver = setTokens(`handoffSummaryOver`);

// keep-warm's knobs travel as one object, so every row writes the whole of it back.
const keepWarm = computed((): KeepWarmSettings => settings.value?.keepWarm ?? KeepWarmSettingsSchema.parse({}));
const patchKeepWarm = (change: Partial<KeepWarmSettings>): void => patchWarm({ keepWarm: { ...keepWarm.value, ...change } });

// One clamp for the three numeric keep-warm rows: an emptied field takes the bound, and the input shows what was kept.
const setBounded =
    (key: `hours` | `minTokens` | `reserve`) =>
    (event: Event): void => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement)) {
            return;
        }
        const value = clampCount(Number(input.value) || 0, numberSetting(KeepWarmSettingsSchema.shape[key]));
        input.value = String(value);
        patchKeepWarm({ [key]: value });
    };
const WARM_HOURS = numberSetting(KeepWarmSettingsSchema.shape.hours);
const WARM_TOKENS = numberSetting(KeepWarmSettingsSchema.shape.minTokens);
const WARM_RESERVE = numberSetting(KeepWarmSettingsSchema.shape.reserve);
const setKeepWarmHours = setBounded(`hours`);
const setKeepWarmMinTokens = setBounded(`minTokens`);
const setKeepWarmReserve = setBounded(`reserve`);

const FAILURES = numberSetting(SandboxSettingsSchema.shape.automationFailureLimit);
const setAutomationFailureLimit = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const automationFailureLimit = clampCount(Number(input.value) || 0, FAILURES);
    input.value = String(automationFailureLimit);
    patch({ automationFailureLimit });
};

const TURN_CAP = numberSetting(SandboxSettingsSchema.shape.turnCapMinutes);
const setTurnCap = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const turnCapMinutes = clampCount(Number(input.value) || TURN_CAP.default, TURN_CAP);
    input.value = String(turnCapMinutes);
    patch({ turnCapMinutes });
};

// How many fresh sessions in a row carry a conversation on past a large context (the daemon's loops/context-continue.ts).
const CONTEXT_CONTINUES = numberSetting(SandboxSettingsSchema.shape.contextContinues);
const setContextContinues = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const contextContinues = clampCount(Number(input.value) || 0, CONTEXT_CONTINUES);
    input.value = String(contextContinues);
    patch({ contextContinues });
};

const THREADS = numberSetting(SandboxSettingsSchema.shape.automationThreadsAtOnce);
const setAutomationThreadsAtOnce = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
        return;
    }
    const automationThreadsAtOnce = clampCount(Number(input.value) || 0, THREADS);
    input.value = String(automationThreadsAtOnce);
    patch({ automationThreadsAtOnce });
};
</script>

<template>
    <!-- Its sections stacked here at the page's rhythm, so whatever mounts it cannot leave two headers touching. -->
    <div class="flex flex-col gap-6">
        <RowGroup data-setting="agent-turn-breaks" :label="t(`sandbox.agentRecovery.turnBreaks`)">
            <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentRecovery.turnBreaks`)" /></template>
            <!-- The default for every conversation; a chat's own control writes an override for that chat alone. -->
            <Row icon="clock" :title="breakLabel(`limit`)" :description="t(`sandbox.agentRecovery.limitPolicyNote`)">
                <template #control>
                    <SegmentedControl
                        v-model="limitPolicy"
                        :options="limitRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>

            <!-- How the held turn continues once its cache is cold: the whole session, a trimmed copy, or a summary. The chat's
                 card asks each time and preselects this; measured in sandbox/bench/handoff-bench.ts. -->
            <Row
                v-if="advanced"
                data-setting="agent-turn-handoff"
                icon="history"
                :title="t(`sandbox.agentRecovery.handoff`)"
                :description="t(`sandbox.agentRecovery.handoffNote`)"
            >
                <template #control>
                    <SegmentedControl
                        v-model="limitHandoff"
                        :options="handoffRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>
            <template v-if="advanced && limitHandoff === `suggested`">
                <Row icon="history" :title="t(`sandbox.agentRecovery.carryUnder`)" :description="t(`sandbox.agentRecovery.carryUnderNote`)">
                    <template #control>
                        <input
                            type="number"
                            min="0"
                            step="10000"
                            :aria-label="t(`sandbox.agentRecovery.carryUnder`)"
                            class="ui-field-box ui-field-sm w-24 text-right"
                            :value="settings?.limitMoveCarryUnder ?? SandboxSettingsSchema.shape.limitMoveCarryUnder.parse(undefined)"
                            :disabled="settings === undefined"
                            @change="setLimitMoveCarryUnder"
                        />
                    </template>
                </Row>
                <Row icon="align-left" :title="t(`sandbox.agentRecovery.summaryOver`)" :description="t(`sandbox.agentRecovery.summaryOverNote`)">
                    <template #control>
                        <input
                            type="number"
                            min="0"
                            step="10000"
                            :aria-label="t(`sandbox.agentRecovery.summaryOver`)"
                            class="ui-field-box ui-field-sm w-24 text-right"
                            :value="settings?.handoffSummaryOver ?? SandboxSettingsSchema.shape.handoffSummaryOver.parse(undefined)"
                            :disabled="settings === undefined"
                            @change="setHandoffSummaryOver"
                        />
                    </template>
                </Row>
            </template>

            <Row icon="refresh" :title="breakLabel(`outage`)" :description="t(`sandbox.agentRecovery.outagePolicyNote`)">
                <template #control>
                    <SegmentedControl
                        v-model="outagePolicy"
                        :options="outageRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>

            <Row icon="pause" :title="breakLabel(`stopped`)" :description="t(`sandbox.agentRecovery.stopPolicyNote`)">
                <template #control>
                    <SegmentedControl
                        v-model="stopPolicy"
                        :options="stoppedRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>

            <!-- How long one turn may run on a loop the sandbox drives itself (OpenCode, ACP, Pi, Muse) before it is ended; a
                 subagent that reaches it is carried on rather than failed. -->
            <Row
                v-if="advanced"
                data-setting="agent-turn-cap"
                icon="clock"
                :title="t(`sandbox.agentRecovery.turnCap`)"
                :description="t(`sandbox.agentRecovery.turnCapNote`)"
            >
                <template #control>
                    <input
                        type="number"
                        :min="TURN_CAP.min"
                        :max="TURN_CAP.max"
                        :aria-label="t(`sandbox.agentRecovery.turnCapLabel`)"
                        class="ui-field-box ui-field-sm w-20 text-right"
                        :value="settings?.turnCapMinutes ?? TURN_CAP.default"
                        :disabled="settings === undefined"
                        @change="setTurnCap"
                    />
                </template>
            </Row>

            <!-- The door, not an ending: a message the sandbox held because memory was short, which nothing ran. -->
            <Row icon="cpu" :title="breakLabel(`memory`)" :description="t(`sandbox.agentRecovery.memoryPolicyNote`)">
                <template #control>
                    <SegmentedControl
                        v-model="memoryPolicy"
                        :options="memoryRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>

            <!-- A turn the sandbox killed because memory ran out, under a running daemon or by a restart memory caused: it
                 ran, so it is the memory wall's twin rather than the door's, and on by default where the restart switch
                 below is off, since the sandbox knows the cause and never sends back the turn that caused it. -->
            <Row icon="cpu" :title="breakLabel(`memoryKill`)" :description="t(`sandbox.agentRecovery.memoryKillPolicyNote`)">
                <template #control>
                    <SegmentedControl
                        v-model="memoryKillPolicy"
                        :options="memoryKillRows"
                        size="xs"
                        :wrap="true"
                        :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                    />
                </template>
            </Row>

            <!-- The one ending with nobody watching it, so it asks no question in chat and stays a switch: an update, an
                 environment approval, or an image rebuild recreating the container under a running turn. -->
            <Row icon="refresh" :title="t(`sandbox.agentRecovery.resumeTurnsAfterRestart`)" :description="t(`sandbox.agentRecovery.pickUpInFlight`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="settings?.autoResumeOnRestart ?? true"
                        :disabled="settings === undefined"
                        @update:model-value="(value: boolean) => patch({ autoResumeOnRestart: value })"
                    />
                </template>
            </Row>

            <!-- A turn that ended by itself because its context grew large, with work open: how many fresh sessions in
                 a row carry it on; 0 only says so in the chat. -->
            <Row
                data-setting="agent-context-continues"
                icon="refresh"
                :title="t(`sandbox.agentRecovery.contextContinues`)"
                :description="t(`sandbox.agentRecovery.contextContinuesNote`)"
            >
                <template #control>
                    <input
                        type="number"
                        :min="CONTEXT_CONTINUES.min"
                        :max="CONTEXT_CONTINUES.max"
                        :aria-label="t(`sandbox.agentRecovery.contextContinuesLabel`)"
                        class="ui-field-box ui-field-sm w-20 text-right"
                        :value="settings?.contextContinues ?? CONTEXT_CONTINUES.default"
                        :disabled="settings === undefined"
                        @change="setContextContinues"
                    />
                </template>
            </Row>

            <!-- Jobs failing every run stop instead of consuming another scheduled turn. -->
            <Row
                v-if="advanced"
                data-setting="agent-failing-automation"
                icon="stop"
                :title="t(`sandbox.agentRecovery.stopFailingAutomation`)"
                :description="t(`sandbox.agentRecovery.disableAutomationAfterConsecutive`)"
            >
                <template #control>
                    <input
                        type="number"
                        :min="FAILURES.min"
                        :max="FAILURES.max"
                        :aria-label="t(`sandbox.agentRecovery.consecutiveFailuresBeforeAutomation`)"
                        class="ui-field-box ui-field-sm w-16 text-right"
                        :value="settings?.automationFailureLimit ?? FAILURES.default"
                        :disabled="settings === undefined"
                        @change="setAutomationFailureLimit"
                    />
                </template>
            </Row>

            <!-- The other automation ceiling: each team-chat thread is its own agent turn, so this bounds how many one busy
                 channel starts at once; a thread past it waits and its channel is told it is queued. -->
            <Row
                v-if="advanced"
                data-setting="agent-automation-threads"
                icon="users"
                :title="t(`sandbox.agentRecovery.threadsAtOnce`)"
                :description="t(`sandbox.agentRecovery.threadsAtOnceNote`)"
            >
                <template #control>
                    <input
                        type="number"
                        :min="THREADS.min"
                        :max="THREADS.max"
                        :aria-label="t(`sandbox.agentRecovery.threadsAtOnceLabel`)"
                        class="ui-field-box ui-field-sm w-16 text-right"
                        :value="settings?.automationThreadsAtOnce ?? THREADS.default"
                        :disabled="settings === undefined"
                        @change="setAutomationThreadsAtOnce"
                    />
                </template>
            </Row>
            <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
        </RowGroup>
        <!-- After a person's turn, off by default: each refresh spends the account's allowance on a chat nobody is using
             yet. While subagents work, on: their reports are sure to wake the chat. -->
        <RowGroup data-setting="agent-idle-chats" :label="t(`sandbox.agentRecovery.keepWarmGroup`)">
            <Row icon="sun" :title="t(`sandbox.agentRecovery.keepWarm`)" :description="t(`sandbox.agentRecovery.keepWarmNote`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="keepWarm.auto"
                        :disabled="settings === undefined"
                        @update:model-value="(value: boolean) => patchKeepWarm({ auto: value })"
                    />
                </template>
            </Row>
            <Row icon="users" :title="t(`sandbox.agentRecovery.keepWarmSubagents`)" :description="t(`sandbox.agentRecovery.keepWarmSubagentsNote`)">
                <template #control>
                    <ToggleSwitch
                        :model-value="keepWarm.subagents"
                        :disabled="settings === undefined"
                        @update:model-value="(value: boolean) => patchKeepWarm({ subagents: value })"
                    />
                </template>
            </Row>
            <Row v-if="keepWarm.auto" icon="clock" :title="t(`sandbox.agentRecovery.keepWarmHours`)" :description="t(`sandbox.agentRecovery.keepWarmHoursNote`)">
                <template #control>
                    <input
                        type="number"
                        :min="WARM_HOURS.min"
                        :max="WARM_HOURS.max"
                        :aria-label="t(`sandbox.agentRecovery.keepWarmHoursLabel`)"
                        class="ui-field-box ui-field-sm w-16 text-right"
                        :value="keepWarm.hours"
                        @change="setKeepWarmHours"
                    />
                </template>
            </Row>
            <!-- The floor both switches share. -->
            <Row
                v-if="keepWarm.auto || keepWarm.subagents"
                icon="database"
                :title="t(`sandbox.agentRecovery.keepWarmMinTokens`)"
                :description="t(`sandbox.agentRecovery.keepWarmMinTokensNote`)"
            >
                <template #control>
                    <input
                        type="number"
                        :min="WARM_TOKENS.min"
                        :max="WARM_TOKENS.max"
                        step="10000"
                        :aria-label="t(`sandbox.agentRecovery.keepWarmMinTokensLabel`)"
                        class="ui-field-box ui-field-sm w-24 text-right"
                        :value="keepWarm.minTokens"
                        @change="setKeepWarmMinTokens"
                    />
                </template>
            </Row>
            <Row icon="usage" :title="t(`sandbox.agentRecovery.keepWarmReserve`)" :description="t(`sandbox.agentRecovery.keepWarmReserveNote`)">
                <template #control>
                    <input
                        type="number"
                        :min="WARM_RESERVE.min"
                        :max="WARM_RESERVE.max"
                        :aria-label="t(`sandbox.agentRecovery.keepWarmReserveLabel`)"
                        class="ui-field-box ui-field-sm w-16 text-right"
                        :value="keepWarm.reserve"
                        :disabled="settings === undefined"
                        @change="setKeepWarmReserve"
                    />
                </template>
            </Row>
            <RowNote v-if="keepWarmRefusal !== undefined" variant="block"><Notice :of="keepWarmRefusal" /></RowNote>
        </RowGroup>
    </div>
</template>
