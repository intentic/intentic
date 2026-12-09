<script setup lang="ts">
import { Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, LANE } from "../../../components/explainerAtoms";

// The (i) beside "Waiting for your approval": why an extension written straight into the workspace waits. Two lanes
// that end in the same place, drawn so the only difference is the gate: one that landed was said yes to in its land's
// review, one written here meets the Approve press first, and nothing of it runs before that. The yes is pinned to the
// powers it declares, so a new one asks again (extension-approvals.ts, landed-extensions.ts).

const t = useT();

// The gate: the one step a reader has to take, in the section's own warning tone.
const GATE = toneTint(`warning`, `soft`, `flex shrink-0 flex-col gap-1 rounded-md border px-1.5 py-1 text-2xs text-content`);
// What the yes allows: bars stand in for the powers the card below lists by name.
const POWERS = [`w-12`, `w-8`] as const;
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.extensionsInstalled.waitingForApproval`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.extensionsInstalled.waitingExplainer.title`) }}</p>

            <figure class="m-0 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Lane, its yes, the way on, the outcome: one grid, so both "Runs" line up and the gate is what differs. -->
                <div class="grid grid-cols-[auto_auto_minmax(1rem,1fr)_auto] items-center gap-x-2 gap-y-3">
                    <span :class="LANE" class="flex items-center gap-1"
                        ><Icon name="git-branch" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.landed`) }}</span
                    >
                    <span :class="BOX"
                        ><Icon name="check" :class="toneInk(`success`)" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.inReview`) }}</span
                    >
                    <span class="flex min-w-0 items-center"
                        ><span class="h-px flex-1 bg-line-strong" /><Icon name="arrow-right" :class="ARROW"
                    /></span>
                    <span :class="BOX_GOOD"><Icon name="play" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.runs`) }}</span>

                    <span :class="LANE" class="flex items-center gap-1"
                        ><Icon name="pencil" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.writtenHere`) }}</span
                    >
                    <span :class="GATE">
                        <span class="flex items-center gap-1"
                            ><Icon name="lock" :class="toneInk(`warning`)" />{{ t(`sandbox.extensionsInstalled.approve`) }}</span
                        >
                        <span v-for="width in POWERS" :key="width" class="flex items-center gap-1 text-[0.625rem] leading-none text-subtle">
                            +<span class="h-1.5 rounded-full bg-line-strong" :class="width" />
                        </span>
                    </span>
                    <span class="flex min-w-0 items-center"
                        ><span class="h-px flex-1 bg-line-strong" /><Icon name="arrow-right" :class="ARROW"
                    /></span>
                    <span :class="BOX_GOOD"><Icon name="play" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.runs`) }}</span>
                </div>
            </figure>

            <span class="flex items-center gap-2 text-muted">
                <Icon name="refresh" class="shrink-0 text-subtle" />{{ t(`sandbox.extensionsInstalled.waitingExplainer.asksAgain`) }}
            </span>
        </div>
    </InfoHint>
</template>
