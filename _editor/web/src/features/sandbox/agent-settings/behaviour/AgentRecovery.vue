<script setup lang="ts">
import { HANDOFF_MODES, type LimitHandoff } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { turnBreaksOf } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { MemoryKillPolicy, ModeBreak, TurnBreak, TurnBreakOverrides, TurnBreakPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import { Notice, Row, RowGroup, RowNote, SegmentedControl, ToggleSwitch } from "@intentic/ui";
import { computed } from "vue";
import { breakAnswers, breakLabel } from "../../../../models/conversations/endings/turnBreak";
import { handoffLabel } from "../../../../models/conversations/endings/handoffChoice";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { useT } from "@intentic/ui/i18n";
import { clampCount, numberSetting } from "../models/numberInputs";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import HintLanes from "../../../../components/hint/HintLanes.vue";

// FOLLOWS THE MODE (2026-12-19). A usage limit, an outage and a stop answer as the sandbox runs: hands-off sends the turn
// on by itself (once at the reset; a few tries at most), hands-on waits for the reader (contract sandbox-mode.ts
// MODE_TURN_BREAKS). Each row's first pill is that answer, "By mode: …", and any other is the owner's own for that ending
// alone (settings `turnBreaks`), kept when the mode changes. The whole group is on the Agent page's Advanced side.
//
// The standing answer to each ending's one question, in the same words the chat asks it in (models/conversations/endings/turnBreak.ts).
// One answer per row, never a set of switches over the same wall: two independent booleans over a spent allowance
// spelled a fourth posture ("move, else hold") nobody would choose, and left every surface guessing which of them was
// the one in force. Every ending that ran something starts at `wait`: a re-run spends the owner's allowance on a turn
// already sent once. The memory endings are the sandbox's own housekeeping rather than a question the owner comes here
// to answer: a message held for low memory (memoryPolicy) has no row at all, since nothing ran and sending it once there
// is room is what Send meant; a turn killed for memory is Advanced, kept only because it re-runs work that ran, the
// trade-off the restart switch offers, and a restart memory caused goes by it instead of that switch.
// Simple is the questions and the restart switch, one answer each, which is what a reader comes here to set; Advanced
// adds how a held turn continues, the memory-kill answer, and the two counts (how many fresh sessions carry a large
// context on, and how many failures in a row switch an automation off). The lines the suggestion follows, the turn cap,
// the automation threads and what keeps an idle chat's cache warm are the sandbox's own: it measures them. A search
// answer naming an Advanced row opens Advanced (detailLevel.ts).

const t = useT();
const level = useDetailLevel(`turn-breaks`, [`agent-turn-handoff`, `agent-memory-kill`, `agent-context-continues`, `agent-failing-automation`]);
const advanced = computed(() => level.value === `advanced`);

const { settings, patch, refusal } = useSandboxSettings();

// Built in a computed, not a table at import: `t` reads the active language when it is CALLED.
const rowsFor = (ending: TurnBreak) =>
    computed(() =>
        breakAnswers(ending).map((answer) => ({ label: answer.label, value: answer.value, title: { title: answer.label, note: answer.brief } })),
    );
const limitRows = rowsFor(`limit`);
const outageRows = rowsFor(`outage`);
const stoppedRows = rowsFor(`stopped`);
const memoryKillRows = rowsFor(`memoryKill`);

// The pill that follows the mode, then the ending's own answers.
const FOLLOW = `follow`;
type BreakPick = TurnBreakPolicy | typeof FOLLOW;
const byMode = (ending: ModeBreak): TurnBreakPolicy => turnBreaksOf({ mode: settings.value?.mode ?? `hands-on`, turnBreaks: {} })[ending];
const pickRowsFor = (ending: ModeBreak, answers: ReturnType<typeof rowsFor>) =>
    computed(() => {
        const answer = answers.value.find((row) => row.value === byMode(ending))?.label ?? ``;
        const label = t(`sandbox.agentRecovery.byMode`, { answer });
        return [{ label, value: FOLLOW as BreakPick, title: { title: label, note: t(`sandbox.agentRecovery.byModeBrief`) } }, ...answers.value];
    });
const limitPicks = pickRowsFor(`limit`, limitRows);
const outagePicks = pickRowsFor(`outage`, outageRows);
const stoppedPicks = pickRowsFor(`stopped`, stoppedRows);
const pickFor = (ending: ModeBreak) =>
    computed<BreakPick>({
        get: () => settings.value?.turnBreaks?.[ending] ?? FOLLOW,
        set: (value) => {
            const { [ending]: _dropped, ...others } = settings.value?.turnBreaks ?? {};
            // SAFETY: the control offers this ending's own answers alone (TURN_BREAK_POLICIES), which its override takes.
            patch({ turnBreaks: (value === FOLLOW ? others : { ...others, [ending]: value }) as TurnBreakOverrides });
        },
    });
const limitPolicy = pickFor(`limit`);
const outagePolicy = pickFor(`outage`);
const stopPolicy = pickFor(`stopped`);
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

// What the two counts say beside the number: zero switches either one off.
const inARow = (count: number): string => (count === 0 ? t(`sandbox.hostPower.never`) : t(`sandbox.agentRecovery.inARow`, {}, count));
</script>

<template>
    <RowGroup data-setting="agent-turn-breaks" :label="t(`sandbox.agentRecovery.turnBreaks`)">
        <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentRecovery.turnBreaks`)" /></template>
        <!-- The default for every conversation; a chat's own control writes an override for that chat alone. -->
        <Row icon="clock" :title="breakLabel(`limit`)">
            <template #control>
                <SegmentedControl
                    v-model="limitPolicy"
                    :options="limitPicks"
                    size="xs"
                    :wrap="true"
                    :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                />
            </template>
        </Row>

        <!-- How the held turn continues once its cache is cold: the whole session, a trimmed copy, or a summary. The chat's
             card asks each time and preselects this. -->
        <Row v-if="advanced" data-setting="agent-turn-handoff" icon="history" :title="t(`sandbox.agentRecovery.handoff`)">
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

        <Row icon="refresh" :title="breakLabel(`outage`)">
            <template #control>
                <SegmentedControl
                    v-model="outagePolicy"
                    :options="outagePicks"
                    size="xs"
                    :wrap="true"
                    :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                />
            </template>
        </Row>

        <Row icon="pause" :title="breakLabel(`stopped`)">
            <template #control>
                <SegmentedControl
                    v-model="stopPolicy"
                    :options="stoppedPicks"
                    size="xs"
                    :wrap="true"
                    :class="{ 'pointer-events-none opacity-60': settings === undefined }"
                />
            </template>
        </Row>

        <!-- A turn the sandbox killed because memory ran out, under a running daemon or by a restart memory caused: it
             ran, so it is the memory wall's twin rather than the door's, and on by default where the restart switch
             below is off, since the sandbox knows the cause and never sends back the turn that caused it. -->
        <Row v-if="advanced" data-setting="agent-memory-kill" icon="cpu" :title="breakLabel(`memoryKill`)">
            <template #hint>
                <HintLanes
                    :title="t(`sandbox.agentRecovery.memoryKillHint.title`)"
                    :lanes="[
                        {
                            steps: [
                                { icon: `robot`, text: t(`sandbox.agentRecovery.memoryKillHint.others`) },
                                { icon: `refresh`, text: t(`sandbox.agentRecovery.memoryKillHint.asPicked`) },
                            ],
                        },
                        {
                            steps: [
                                { icon: `cpu`, text: t(`sandbox.agentRecovery.memoryKillHint.culprit`) },
                                { icon: `pause`, text: t(`sandbox.agentRecovery.memoryKillHint.waits`), tone: `faded` },
                            ],
                        },
                    ]"
                />
            </template>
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
        <Row icon="refresh" :title="t(`sandbox.agentRecovery.resumeTurnsAfterRestart`)">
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
        <Row v-if="advanced" data-setting="agent-context-continues" icon="refresh" :title="t(`sandbox.agentRecovery.contextContinues`)">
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
                <span class="text-xs text-subtle">{{ inARow(settings?.contextContinues ?? CONTEXT_CONTINUES.default) }}</span>
            </template>
        </Row>

        <!-- Jobs failing every run stop instead of consuming another scheduled turn. -->
        <Row v-if="advanced" data-setting="agent-failing-automation" icon="stop" :title="t(`sandbox.agentRecovery.stopFailingAutomation`)">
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
                <span class="text-xs text-subtle">{{ inARow(settings?.automationFailureLimit ?? FAILURES.default) }}</span>
            </template>
        </Row>

        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
