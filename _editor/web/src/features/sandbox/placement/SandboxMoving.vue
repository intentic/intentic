<script setup lang="ts">
import { BrandMark, Icon, SandboxLogo, toneInk } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import type { OsMark } from "@intentic/ui/device-machine";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import ProgressMeter from "../../../components/progress/ProgressMeter.vue";
import type { Progress } from "../../../components/progress/progress";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { machineMark } from "../../../models/sandbox/devices/deviceRows";
import { type Handover, type HandoverEnd, handoverPatienceMs, handoverStages } from "../../../models/sandbox/devices/placement/handover";
import { useMachineRows } from "./useMoveTo";

// THE WINDOW WHILE ITS OWN SANDBOX MOVES (2026-12-10): drawn by the gate in place of the page from the daemon's `handover`
// until the sandbox answers again and where it runs is read (handoverWatch.ts). Calm on purpose: nothing is broken and
// nothing waits on the reader, so it carries no alarm and no button, only the two computers with the sandbox between
// them, the stretches of the move (what the page last heard as done, what it waits through now), and the clock against
// the plan's estimate. The lost-connection card and the stale-page frame stand down while it shows.

const t = useT();

const { handover } = defineProps<{ handover: Handover }>();

const { active } = useSandbox();
const { rows } = useMachineRows();

// Each computer under its OS's mark, as the board draws it; a computer the last reading no longer holds keeps its name.
const markOf = (end: HandoverEnd): OsMark => {
    const machine = rows.value.find((row) => row.key === end.key);
    return machine === undefined ? { icon: `desktop` } : machineMark(machine);
};
const ends = computed(() => [
    { key: `from`, end: handover.from, mark: markOf(handover.from), idle: true },
    { key: `to`, end: handover.to, mark: markOf(handover.to), idle: false },
]);

const stages = computed(() => handoverStages(handover));
const now = useNow();
// The wait is the silence: from the moment it stopped answering, against the plan's estimate of the gap.
const wait = computed<Progress>(() => ({
    elapsedMs: Math.max(0, now.value - (handover.quietAt ?? handover.startedAt)),
    expectedMs: handover.expectedMs,
    giveUpMs: handoverPatienceMs(handover),
}));
const route = computed(() => t(`sandbox.placement.handover.route`, { from: handover.from.name, to: handover.to.name }));
</script>

<template>
    <section class="flex h-full w-full items-center justify-center p-8" data-sandbox-moving role="status" aria-live="polite">
        <div class="flex w-full max-w-md flex-col items-center gap-6 text-center">
            <!-- The move as a picture: where it was, the sandbox on its way, where it goes. -->
            <div class="flex w-full items-center gap-3" role="img" :aria-label="route">
                <template v-for="(side, at) in ends" :key="side.key">
                    <span v-if="at === 1" class="relative flex min-w-0 flex-1 items-center" aria-hidden="true">
                        <span class="h-px flex-1 border-t border-dashed border-line-strong" />
                        <span class="mx-2 flex shrink-0 rounded-lg shadow-sm motion-safe:animate-pulse">
                            <SandboxLogo :size="28" :image="active?.image ?? null" :name="handover.name" />
                        </span>
                        <span class="h-px flex-1 border-t border-dashed border-line-strong" />
                    </span>
                    <span class="flex w-24 shrink-0 flex-col items-center gap-1.5">
                        <BrandMark :size="40" :name="side.end.name" :icon="side.mark.icon" :tint="side.mark.tint" :idle="side.idle" />
                        <span class="max-w-full truncate text-xs" :class="side.idle ? `text-muted` : `text-content`">{{ side.end.name }}</span>
                    </span>
                </template>
            </div>

            <div class="flex flex-col gap-1">
                <h2 class="text-lg font-medium text-content">{{ t(`sandbox.placement.handover.title`, { to: handover.to.name }) }}</h2>
                <p class="text-sm text-muted">{{ t(`sandbox.placement.handover.reconnects`) }}</p>
            </div>

            <ol class="flex w-full max-w-xs flex-col gap-2 text-left" :aria-label="t(`sandbox.placement.handover.steps`)">
                <li v-for="stage in stages" :key="stage.key" class="flex min-w-0 items-center gap-2.5 text-sm">
                    <span class="flex size-4 shrink-0 items-center justify-center">
                        <Icon v-if="stage.state === `done`" name="check-circle" :class="toneInk(`success`, `text-sm`)" aria-hidden="true" />
                        <Icon v-else-if="stage.state === `now`" name="spinner" spin :class="toneInk(`info`, `text-sm`)" aria-hidden="true" />
                        <span v-else class="size-2 rounded-full border border-line-strong" aria-hidden="true" />
                    </span>
                    <span class="min-w-0" :class="stage.state === `next` ? `text-subtle` : `text-content`">{{ stage.words }}</span>
                </li>
            </ol>

            <ProgressMeter v-if="handover.phase !== `checking`" :progress="wait" compact class="max-w-xs" />
        </div>
    </section>
</template>
