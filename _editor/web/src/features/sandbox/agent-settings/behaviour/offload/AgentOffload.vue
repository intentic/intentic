<script setup lang="ts">
import { Notice, Picker, Row, RowGroup, RowNote } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { rpcQuery } from "../../../../../client/sandbox/rpcQuery";
import { useSandboxQuery } from "../../../../../client/sandbox/useSandboxQuery";
import { useRunners } from "../../../../../models/sandbox/devices/useRunners";
import { useSandboxSettings } from "../../../../../models/sandbox/useSandboxSettings";
import type { SessionsPlacement } from "@intentic/sandbox-contract/schemas/offload";
import DetailSwitch from "../../../../../parts/sandbox/DetailSwitch.vue";
import { useDetailLevel } from "../../../../../parts/sandbox/detailLevel";
import OffloadExplainer from "../explainers/OffloadExplainer.vue";
import { HERE, kindDetail, kindTitle, sessionsOptions, targetOptions, unavailableRunner, withCommandTarget, withSessions } from "./offloadRows";
import { here, page } from "../../../../../lib/routes/links";

// "Where heavy work runs" (settings `offload`): each kind of heavy command an agent runs, either here or on a runner on
// one of your machines. The kinds are the heavy-command rules this sandbox queues by (GET /offload/kinds), so a rule the
// owner adds shows up here too. A runner is added from Devices, per machine. Simple is the one choice a person meets
// in the composer, new chats; Advanced adds a row per kind of command.
const t = useT();
const level = useDetailLevel(`offload`);

const { settings, patch, refusal } = useSandboxSettings();
const { query: kindsQuery } = useSandboxQuery(rpcQuery(`offload.kinds`));
const { runners } = useRunners();

const kinds = computed(() => kindsQuery.data.value?.kinds ?? []);
const offload = computed(() => settings.value?.offload ?? { commands: {}, sessions: `suggest` as const });
const options = computed(() => targetOptions(runners.value));
const noRunners = computed(() => runners.value.length === 0);

const setSessions = (sessions: SessionsPlacement | undefined): void => {
    if (sessions !== undefined) {
        patch({ offload: withSessions(offload.value, sessions) });
    }
};

const setKind = (kind: string, runner: string | undefined): void => {
    if (runner !== undefined) {
        patch({ offload: withCommandTarget(offload.value, kind, runner) });
    }
};
</script>

<template>
    <RowGroup data-setting="agent-offload" :label="t(`sandbox.agentOffload.title`)">
        <template #info><OffloadExplainer /></template>
        <template #actions><DetailSwitch v-model="level" :label="t(`sandbox.agentOffload.title`)" /></template>
        <!-- What offloading is lives in the (i); the page only says why nothing can move yet, with the way to fix it. -->
        <RowNote v-if="noRunners" icon="exclamation-circle" tone="warning">
            <i18n-t keypath="sandbox.agentOffload.noRunners" tag="span" scope="global">
                <template #devices
                    ><RouterLink :to="here(page.devices())" class="underline">{{ t(`sandbox.words.devicesSection`) }}</RouterLink></template
                >
            </i18n-t>
        </RowNote>

        <!-- New chats, before the commands: the bigger move, and the one a person meets in the composer. -->
        <Row icon="desktop" :title="t(`sandbox.agentOffload.sessionsTitle`)" :description="t(`sandbox.agentOffload.sessionsDetail`)">
            <template #control>
                <Picker
                    :model-value="offload.sessions"
                    :options="sessionsOptions()"
                    :disabled="settings === undefined || noRunners"
                    class="w-40 justify-between text-xs"
                    :aria-label="t(`sandbox.agentOffload.sessionsTitle`)"
                    :header="t(`sandbox.agentOffload.sessionsTitle`)"
                    @update:model-value="setSessions"
                />
            </template>
        </Row>

        <Row v-for="kind in level === `advanced` ? kinds : []" :key="kind.id" icon="bolt" :title="kindTitle(kind)" :description="kindDetail(kind)">
            <template #control>
                <Picker
                    :model-value="offload.commands[kind.id] ?? HERE"
                    :options="options"
                    :disabled="settings === undefined"
                    class="w-40 justify-between text-xs"
                    :aria-label="kindTitle(kind)"
                    :header="t(`sandbox.agentOffload.runsOn`)"
                    @update:model-value="(next: string | undefined) => setKind(kind.id, next)"
                />
            </template>
            <template v-if="unavailableRunner(offload.commands[kind.id], runners) !== undefined" #below>
                <p class="text-2xs text-muted">{{ unavailableRunner(offload.commands[kind.id], runners) }}</p>
            </template>
        </Row>
        <RowNote v-if="refusal !== undefined" variant="block"><Notice :of="refusal" /></RowNote>
    </RowGroup>
</template>
