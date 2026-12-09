<script setup lang="ts">
import { Button, Notice, Row, RowGroup, RowNote, ui } from "@intentic/ui";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { numberSetting, commitCount } from "../models/numberInputs";
import { useGuardrails } from "../../../../models/sandbox/guardrails/useGuardrails";
import { ruleWord } from "../../../../models/sandbox/guardrails/guardrailWords";
import { useT } from "@intentic/ui/i18n";
import DetailSwitch from "../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../parts/sandbox/detailLevel";
import SubagentsExplainer from "./explainers/SubagentsExplainer.vue";
import { here, page } from "../../../../lib/routes/links";

// Three ceilings over one activity, starting subagents, and how long a subagent refused for a spent allowance waits for
// its reset before it stops instead (childRerunHorizonHours): how wide one fan-out is, the lifetime budget per conversation,
// and how deep delegation nests. Then how much of each allowance window the daemon's plan leaves for the owner's own
// chats (subagentReservePercent); the plan itself is always on (its switch, subagentBudget, was retired 2026-11-25). They
// bound every subagent, spawned or started in-process by the runtime's own Agent tool. Bounds mirror SandboxSettingsSchema
// so the box never accepts a number the save would reject. Whether it may spawn one at all (a conversation of its own, on
// any provider) after the turn read outside content is a guardrail, set on Guardrails beside every other thing it may do
// without asking; it led this group until 2026-10-16, and the group still says what it answers.
// Simple keeps the one a person weighs, how much of the allowance is left for them. Advanced adds the ceilings: the width
// left Simple on 2026-11-25, since a spawned child past it already waits for memory (child-room.ts) and allowance
// (budget-planner.ts) and the width now binds mostly on unmetered providers and the runtime's in-process subagents.
const t = useT();
const level = useDetailLevel(`subagents`);
const advanced = computed(() => level.value === `advanced`);

const { settings, patch, refusal } = useSandboxSettings();

const AT_ONCE = numberSetting(SandboxSettingsSchema.shape.subagentsAtOnce);
const PER_TURN = numberSetting(SandboxSettingsSchema.shape.subagentsPerTurn);
const DEPTH = numberSetting(SandboxSettingsSchema.shape.subagentDepth);
const RERUN_HOURS = numberSetting(SandboxSettingsSchema.shape.childRerunHorizonHours);
const RESERVE = numberSetting(SandboxSettingsSchema.shape.subagentReservePercent);

// What starting one after the turn read outside content answers (the guardrails' `agents.spawnAfterOutside`), in the word
// Guardrails' own picker uses, so the word read here is the one found there. Before then a spawn always runs.
const guardrails = useGuardrails();
const afterOutside = computed(() => guardrails.decide(`agents.spawnAfterOutside`)?.rule);
const spawnLine = computed(() =>
    afterOutside.value === undefined ? undefined : t(`sandbox.agentSubagents.afterOutside`, { rule: ruleWord(afterOutside.value) }),
);
</script>

<template>
    <RowGroup data-setting="agent-subagents" :label="t(`shared.subagents`)">
        <template #info><SubagentsExplainer /></template>
        <template #actions><DetailSwitch v-model="level" :label="t(`shared.subagents`)" /></template>
        <!-- Whether it may spawn after outside content is a guardrail, set on Guardrails beside everything else it may do
             without asking: read-only here, as the row it is, with the way to change it. -->
        <Row icon="subagents" :title="t(`sandbox.agentSubagents.spawnSubagents`)" :description="spawnLine">
            <template #control>
                <Button :as="RouterLink" :to="here(page.sandboxSettings(`guardrails`))" size="small" tier="quiet">
                    {{ t(`sandbox.agentSubagents.changeInGuardrails`) }}
                </Button>
            </template>
        </Row>

        <!-- A spawn past it waits for a sibling to end rather than failing, so a low number serializes work. -->
        <Row
            v-if="advanced"
            icon="users"
            :title="t(`sandbox.agentSubagents.subagentsAtOnce`)"
            :description="t(`sandbox.agentSubagents.maximumDelegatedAgentsRunning`)"
        >
            <template #control>
                <input
                    type="number"
                    :min="AT_ONCE.min"
                    :max="AT_ONCE.max"
                    :value="settings?.subagentsAtOnce ?? AT_ONCE.default"
                    :disabled="settings === undefined"
                    :aria-label="t(`sandbox.agentSubagents.subagentsAtOnce`)"
                    :class="ui.input({ size: `sm` }, 'w-20 text-right')"
                    @change="
                        (event: Event) =>
                            commitCount(event, settings?.subagentsAtOnce ?? AT_ONCE.default, AT_ONCE, (subagentsAtOnce: number) =>
                                patch({ subagentsAtOnce }),
                            )
                    "
                />
            </template>
        </Row>

        <!-- Bounds a long conversation's total rather than one burst: twenty rounds of five reach the same count as one round of a hundred. -->
        <Row
            v-if="advanced"
            icon="clone"
            :title="t(`sandbox.agentSubagents.subagentsPerConversation`)"
            :description="t(`sandbox.agentSubagents.totalDelegatedAgentsAllowed`)"
        >
            <template #control>
                <input
                    type="number"
                    :min="PER_TURN.min"
                    :max="PER_TURN.max"
                    :value="settings?.subagentsPerTurn ?? PER_TURN.default"
                    :disabled="settings === undefined"
                    :aria-label="t(`sandbox.agentSubagents.subagentsPerConversation`)"
                    :class="ui.input({ size: `sm` }, 'w-20 text-right')"
                    @change="
                        (event: Event) =>
                            commitCount(event, settings?.subagentsPerTurn ?? PER_TURN.default, PER_TURN, (subagentsPerTurn: number) =>
                                patch({ subagentsPerTurn }),
                            )
                    "
                />
            </template>
        </Row>

        <!-- The only one of the three whose runaway case multiplies rather than widens. -->
        <Row
            v-if="advanced"
            icon="sitemap"
            :title="t(`sandbox.agentSubagents.nestingDepth`)"
            :description="t(`sandbox.agentSubagents.maximumDelegationDepth`)"
        >
            <template #control>
                <input
                    type="number"
                    :min="DEPTH.min"
                    :max="DEPTH.max"
                    :value="settings?.subagentDepth ?? DEPTH.default"
                    :disabled="settings === undefined"
                    :aria-label="t(`sandbox.agentSubagents.nestingDepth`)"
                    :class="ui.input({ size: `sm` }, 'w-20 text-right')"
                    @change="
                        (event: Event) =>
                            commitCount(event, settings?.subagentDepth ?? DEPTH.default, DEPTH, (subagentDepth: number) => patch({ subagentDepth }))
                    "
                />
            </template>
        </Row>
        <!-- Nobody watches a subagent, so a spent allowance either waits for the reset by itself or ends and says where else the work can go. -->
        <Row
            v-if="advanced"
            icon="clock"
            :title="t(`sandbox.agentSubagents.waitForReset`)"
            :description="t(`sandbox.agentSubagents.waitForResetHours`)"
        >
            <template #control>
                <input
                    type="number"
                    :min="RERUN_HOURS.min"
                    :max="RERUN_HOURS.max"
                    :value="settings?.childRerunHorizonHours ?? RERUN_HOURS.default"
                    :disabled="settings === undefined"
                    :aria-label="t(`sandbox.agentSubagents.waitForReset`)"
                    :class="ui.input({ size: `sm` }, 'w-20 text-right')"
                    @change="
                        (event: Event) =>
                            commitCount(
                                event,
                                settings?.childRerunHorizonHours ?? RERUN_HOURS.default,
                                RERUN_HOURS,
                                (childRerunHorizonHours: number) => patch({ childRerunHorizonHours }),
                            )
                    "
                />
            </template>
        </Row>
        <Row icon="user" :title="t(`sandbox.agentSubagents.keepRoomForYou`)" :description="t(`sandbox.agentSubagents.keepRoomForYouDescription`)">
            <template #control>
                <input
                    type="number"
                    :min="RESERVE.min"
                    :max="RESERVE.max"
                    :value="settings?.subagentReservePercent ?? RESERVE.default"
                    :disabled="settings === undefined"
                    :aria-label="t(`sandbox.agentSubagents.keepRoomForYou`)"
                    :class="ui.input({ size: `sm` }, 'w-20 text-right')"
                    @change="
                        (event: Event) =>
                            commitCount(event, settings?.subagentReservePercent ?? RESERVE.default, RESERVE, (subagentReservePercent: number) =>
                                patch({ subagentReservePercent }),
                            )
                    "
                />
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
