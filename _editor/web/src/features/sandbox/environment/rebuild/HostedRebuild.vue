<script setup lang="ts">
import { HOSTED_REBUILD_HOST } from "@intentic/sandbox-contract/schemas/environment";
import { Button, Code, Notice, timeAgo } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed } from "vue";
import { useHostedBuild } from "../../secrets/useHostedBuild";
import { hostedBuildPhase } from "./hostedBuildPhase";
import { useHostedRebuildStart } from "./hostedRebuildStart";
import { useT } from "@intentic/ui/i18n";
import { environmentBuildFix } from "./buildFix";
import FixWithAgent from "../../../../parts/fleet/FixWithAgent.vue";
import { useRebuildWhenIdle } from "../../../capabilities/connect/hosts/useRebuildWhenIdle";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useOperation } from "../../../../workbench/operations/operations";

// Rebuilds a hosted sandbox's environment, the counterpart of HostRecreate for the lane with no host device: the
// platform builds the approved overlay itself and switches the sandbox to the result. Only shows the build for this
// content's hash, so an older failure doesn't linger against a new recipe. Every phase says when it began: a build
// that has run for an hour and one that started a minute ago used to read the same, under a banner asking for a
// rebuild, with nothing to press.

const t = useT();

const props = defineProps<{
    sandboxId: string;
    // Both read off the daemon; the platform re-hashes the content itself.
    hash: string;
    content: string;
    // A tier below a decision that should come first (a proposal waiting above it), as HostRecreate draws it there.
    text?: boolean;
}>();

const { build, applied, rebuild } = useHostedBuild(() => props.sandboxId);
const { busy, notice, run } = useHostedRebuildStart(rebuild);

// Ticks once a minute, while this build is under way or built: what it moves is "started 12 minutes ago" and the end of
// the swap's window. Another build's, or a failed one, says nothing timed.
const now = useNow(() => build.value?.hash === props.hash && build.value.state !== `failed`, 60_000);
const phase = computed(() => hostedBuildPhase(build.value, applied.value, props.hash, now.value));

// WHEN IDLE (2026-12-19). The sandbox can hold this rebuild until no agent is mid-turn and then ask the platform for it
// itself (the daemon's hosted-self-change.ts), as a device's rebuild waits: a yes the owner's guardrails gave asks it so,
// and so does "Rebuild when they're idle" here while agents work. Rebuild now beside it is the way to take it at once.
const idle = useRebuildWhenIdle();
const { fleet } = useAgents();
const wait = computed(() => {
    const held = idle.wait.value;
    return held?.host === HOSTED_REBUILD_HOST && held.hash === props.hash ? held : undefined;
});
const working = computed(() => fleet.value.filter(turnInFlight).length);
const offerWait = computed(() => !props.text && idle.supported.value && working.value > 0 && wait.value === undefined);
const whenIdle = useOperation(`environment/hosted-rebuild-when-idle`);
const whenIdleFailure = whenIdle.failure;
const changeWhen = (task: () => Promise<void>): Promise<unknown> =>
    whenIdle.run({ what: t(`capabilities.hostRecreate.changingWhen`), failed: t(`capabilities.hostRecreate.waitDidntGoThrough`), quiet: true, task });
const waitForIdle = (): Promise<unknown> => changeWhen(() => idle.ask(HOSTED_REBUILD_HOST, props.hash));
const stopWaiting = (): Promise<unknown> => changeWhen(() => idle.cancel());

// Now, instead of waiting: the held wait is withdrawn first, so the sandbox does not ask for it a second time.
const start = async (): Promise<void> => {
    if (wait.value?.phase === `waiting`) {
        await stopWaiting();
    }
    await run(props.hash, props.content);
};
const buildFix = (error: string | undefined, log: string | undefined) =>
    environmentBuildFix({ title: t(`sandbox.hostedRebuild.buildFailed`, { error: `` }), reason: error, log: log ?? ``, where: `by intentic's build service` });
</script>

<template>
    <div class="flex flex-col gap-2">
        <template v-if="phase.kind === `building`">
            <p class="text-xs text-content">
                {{ t(`sandbox.hostedRebuild.buildingEnvironmentOnMachine`) }}
                {{ t(`sandbox.hostedRebuild.startedAgo`, { ago: timeAgo(phase.since, { now }) }) }}
            </p>
        </template>
        <template v-else-if="phase.kind === `switching`">
            <p class="text-xs text-content">{{ t(`sandbox.hostedRebuild.builtSandboxRestartingOnto`) }}</p>
        </template>
        <template v-else>
            <template v-if="phase.kind === `failed`">
                <p class="text-xs text-danger">{{ t(`sandbox.hostedRebuild.buildFailed`, { error: phase.error }) }}</p>
                <Code v-if="phase.log" :code="phase.log" :label="t(`sandbox.hostedRebuild.buildLogTail`)" />
                <!-- A step that broke the build breaks it again on a retry; reading the log and mending the step is the fix. -->
                <div><FixWithAgent :fix="buildFix(phase.error, phase.log)" /></div>
            </template>
            <!-- Built, and the sandbox never came back on it: said, so the button below reads as the way out. -->
            <p v-else-if="phase.kind === `stalled`" class="text-xs text-content">
                {{ t(`sandbox.hostedRebuild.builtNotSwitched`, { ago: timeAgo(phase.builtAt, { now }) }) }}
            </p>
            <!-- No "to finish" line above it: it leads the Environment card, under the badge that already says a rebuild
                 is waiting. Wraps without shrinking the button: in a narrow column the sentence drops below it instead
                 of squeezing the label. -->
            <!-- Held by the sandbox until nobody is mid-turn: who it waits on, and the way to stop waiting. -->
            <div v-if="wait?.phase === `waiting`" class="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-2xs text-muted" role="status">
                <Icon name="clock" class="shrink-0" aria-hidden="true" />
                <span>{{
                    wait.waitingOn.length > 0
                        ? t(`capabilities.hostRecreate.waitingForAgents`, { names: wait.waitingOn.join(`, `) }, wait.waitingOn.length)
                        : t(`capabilities.hostRecreate.startingOnceIdle`)
                }}</span>
                <Button :label="t(`capabilities.hostRecreate.stopWaiting`)" size="small" tier="quiet" @click="stopWaiting" />
            </div>
            <p v-else-if="wait?.phase === `rebuilding` && phase.kind !== `failed`" class="text-2xs text-muted" role="status">
                {{ t(`sandbox.hostedRebuild.starting`) }}
            </p>
            <div v-else-if="wait?.phase === `failed`" class="flex flex-col gap-1">
                <Notice :of="{ tone: `warning`, title: t(`sandbox.hostedRebuild.idleFailed`), detail: wait.message }" />
                <Button :label="t(`ui.action.dismiss`)" size="small" tier="quiet" class="self-start" @click="stopWaiting" />
            </div>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                <div class="shrink-0">
                    <Button
                        :label="
                            phase.kind === `failed`
                                ? t(`sandbox.hostedRebuild.tryBuildAgain`)
                                : phase.kind === `stalled`
                                  ? t(`sandbox.hostedRebuild.rebuildAgain`)
                                  : t(`sandbox.words.rebuildNow`)
                        "
                        size="small"
                        :tier="text ? `quiet` : `accent`"
                        :loading="busy"
                        @click="start"
                    >
                        <template v-if="!text" #icon><Icon name="bolt" /></template>
                    </Button>
                </div>
                <Button v-if="offerWait" :label="t(`capabilities.hostRecreate.whenIdle`, {}, working)" size="small" tier="boring" @click="waitForIdle">
                    <template #icon><Icon name="clock" /></template>
                </Button>
                <!-- The one fact worth stating: build time counts against this sandbox's awake hours. -->
                <p class="text-2xs text-subtle">{{ t(`sandbox.hostedRebuild.buildMinutesCountAgainst`) }}</p>
            </div>
        </template>
        <Notice v-if="notice" :of="notice" />
        <Notice v-if="whenIdleFailure" :of="whenIdleFailure" />
    </div>
</template>
