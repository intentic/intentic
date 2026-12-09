<script setup lang="ts">
import { REACH_CHECK } from "@intentic/sandbox-contract/schemas/host-reach";
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { ARROW, LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Remote access readiness": what the checks under it protect, drawn rather than told. You walk away and
// the computer must still answer; three things have to hold for that, one per way a risk cuts you off (host-reach.ts
// ReachImpact): it stays awake, or it goes offline; it stays signed in, or it locks; it keeps a screen, or there is
// nothing to show. Under each, two of the settings that decide it, under the same names as the rows below, and what a
// risk among them costs, in the words a risky row's mark says on hover (reachOutcome).

const t = useT();
defineProps<{ label: string }>();

const check = (id: string): string => t(`sandbox.deviceReach.checks.${id}.title`);

const PILLARS = computed(
    () =>
        [
            {
                key: `offline`,
                icon: `bolt`,
                holds: t(`sandbox.deviceReach.explainer.awake`),
                settings: [check(REACH_CHECK.sleep), check(REACH_CHECK.lid)],
                lost: `moon`,
                outcome: t(`sandbox.deviceReach.outcome.offline`),
            },
            {
                key: `locked`,
                icon: `unlock`,
                holds: t(`sandbox.deviceReach.explainer.signedIn`),
                settings: [check(REACH_CHECK.idleLock), check(REACH_CHECK.autoSignIn)],
                lost: `lock`,
                outcome: t(`sandbox.deviceReach.outcome.locked`),
            },
            {
                key: `screen`,
                icon: `screen`,
                holds: t(`sandbox.deviceReach.explainer.screen`),
                settings: [check(REACH_CHECK.lidScreen), check(REACH_CHECK.lockScreenService)],
                lost: `eye-slash`,
                outcome: t(`sandbox.deviceReach.outcome.screen`),
            },
        ] as const,
);
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.deviceReach.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- You go; the computer stays behind and must still answer. -->
                <div class="flex min-w-0 items-center gap-1.5 text-2xs">
                    <span class="flex shrink-0 items-center gap-1 text-muted"
                        ><Icon name="user" class="text-subtle" />{{ t(`sandbox.deviceReach.explainer.youLeave`) }}</span
                    >
                    <span class="h-px min-w-4 flex-1 border-t border-dashed border-line-strong" />
                    <Icon name="arrow-right" :class="ARROW" />
                    <span class="flex min-w-0 items-center gap-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-content">
                        <Icon name="desktop" class="shrink-0 text-subtle" /><span class="truncate">{{
                            t(`sandbox.deviceReach.explainer.answers`)
                        }}</span>
                    </span>
                </div>

                <!-- The three things that must hold, each with the settings that decide it and what it costs when one doesn't.
                     One subgrid, so a name that wraps on a phone keeps the three columns' rows level. -->
                <div class="grid grid-cols-3 grid-rows-[auto_auto_auto] gap-1.5">
                    <div v-for="pillar in PILLARS" :key="pillar.key" class="row-span-3 grid min-w-0 grid-rows-subgrid">
                        <span
                            :class="toneTint(`success`, `strong`)"
                            class="flex min-w-0 flex-col items-center justify-center gap-1 rounded-md border px-1 py-1.5 text-2xs text-content"
                        >
                            <Icon :name="pillar.icon" />
                            <span class="max-w-full break-words text-center leading-tight">{{ pillar.holds }}</span>
                        </span>
                        <span class="flex min-w-0 flex-col gap-0.5 px-0.5 text-[0.625rem] leading-tight text-subtle">
                            <span v-for="setting in pillar.settings" :key="setting" class="break-words">{{ setting }}</span>
                        </span>
                        <span
                            class="flex min-w-0 items-start gap-1 border-t border-dashed border-line-subtle px-0.5 pt-1.5 text-2xs"
                            :class="toneInk(`warning`)"
                        >
                            <Icon :name="pillar.lost" class="shrink-0" /><span class="min-w-0 leading-tight">{{ pillar.outcome }}</span>
                        </span>
                    </div>
                </div>
            </figure>

            <p class="m-0 flex min-w-0 items-center gap-1.5 text-muted">
                <Icon name="wrench" class="shrink-0 text-subtle" />
                <span>{{ t(`sandbox.deviceReach.explainer.fix`) }}</span>
            </p>
        </div>
    </InfoHint>
</template>
