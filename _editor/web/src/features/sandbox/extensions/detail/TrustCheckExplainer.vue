<script setup lang="ts">
import { Icon, InfoHint, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_GOOD, LANE } from "../../../../components/explainerAtoms";
import type { TrustHint } from "./trustChecks";

// The (i) on a trust line in Discover: what that one check looks at, drawn. The scan is a sieve every file of the pinned
// commit falls through; the audit is an agent reading that commit against a written policy; both name the run that
// backs them, since that is what a reader can go and look up (trustChecks.ts). Isolation is the page itself: the bundle
// sits beside the app with the same storage and network, and only its calls into the sandbox pass the manifest.

const t = useT();

const { label, hint } = defineProps<{ label: string; hint: TrustHint }>();

const FIGURE = `m-0 flex flex-col rounded-lg border border-line-subtle bg-canvas/60 p-3`;
// A file's glyph on a plate, the size a chip's mark is.
const GLYPH = `grid size-5 shrink-0 place-items-center rounded-md border border-line-subtle bg-card text-2xs text-muted`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <!-- THE SCAN: the commit's files, through fixed rules, to a verdict. -->
            <template v-if="hint.kind === `scan`">
                <p class="m-0 font-medium text-content">{{ t(`sandbox.discoverDetail.trustHint.scanTitle`) }}</p>
                <figure :class="FIGURE" class="items-center gap-1.5">
                    <span class="flex items-center gap-1">
                        <span :class="BOX" class="font-mono"><Icon name="git-branch" />{{ hint.commit }}</span>
                        <span v-for="n in 4" :key="n" :class="GLYPH"><Icon name="file" /></span>
                    </span>
                    <Icon name="arrow-down" :class="ARROW" />
                    <span class="flex w-full min-w-0 items-center gap-2">
                        <span class="h-px flex-1 bg-line-strong" />
                        <span :class="BOX"><Icon name="shield" />{{ hint.scanner }}</span>
                        <span class="h-px flex-1 bg-line-strong" />
                    </span>
                    <Icon name="arrow-down" :class="ARROW" />
                    <span :class="BOX_GOOD"><Icon name="check" />{{ t(`sandbox.discoverDetail.trustHint.nothingBlocking`) }}</span>
                </figure>
            </template>

            <!-- THE AUDIT: an agent reads the commit against a policy, and the gate opens. -->
            <template v-else-if="hint.kind === `audit`">
                <p class="m-0 font-medium text-content">{{ t(`sandbox.discoverDetail.trustHint.auditTitle`) }}</p>
                <figure :class="FIGURE">
                    <div class="flex items-center gap-1.5">
                        <!-- The code it read: the commit, and bars standing in for its lines. -->
                        <span class="flex shrink-0 flex-col gap-1 rounded-md border border-line bg-card p-1.5">
                            <span class="flex items-center gap-1 font-mono text-2xs text-content"
                                ><Icon name="git-branch" class="text-subtle" />{{ hint.commit }}</span
                            >
                            <span class="h-1 w-14 rounded-full bg-line-strong" />
                            <span class="h-1 w-10 rounded-full bg-line-strong" />
                            <span class="h-1 w-12 rounded-full bg-line-strong" />
                        </span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span class="flex min-w-0 flex-col items-center gap-1">
                            <span :class="BOX"><Icon name="robot" />{{ t(`sandbox.discoverDetail.trustHint.reads`) }}</span>
                            <span class="flex max-w-full min-w-0 items-center gap-1 text-2xs text-subtle">
                                <Icon name="book" class="shrink-0" /><span class="truncate font-mono">{{ hint.policy }}</span>
                            </span>
                        </span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX_GOOD"><Icon name="check" />{{ t(`sandbox.discoverDetail.trustHint.passed`) }}</span>
                    </div>
                </figure>
            </template>

            <!-- ISOLATION: the page the bundle shares, and the one door that is checked. -->
            <template v-else>
                <p class="m-0 font-medium text-content">{{ t(`sandbox.discoverDetail.trustHint.isolationTitle`) }}</p>
                <figure :class="FIGURE" class="gap-2">
                    <span class="flex items-center gap-1.5">
                        <span class="flex gap-0.5" aria-hidden="true">
                            <span v-for="n in 3" :key="n" class="size-1.5 rounded-full bg-line-strong" />
                        </span>
                        <span :class="LANE">{{ t(`sandbox.discoverDetail.trustHint.page`) }}</span>
                    </span>
                    <div class="grid grid-cols-2 gap-1.5">
                        <span :class="BOX" class="justify-center"><Icon name="layout-left" />{{ t(`sandbox.discoverDetail.trustHint.app`) }}</span>
                        <span :class="BOX" class="justify-center"><Icon name="extensions" />{{ t(`sandbox.discoverDetail.trustHint.bundle`) }}</span>
                    </div>
                    <!-- Both reach the same two things. Stretched to the width; the stroke keeps its own. -->
                    <svg viewBox="0 0 300 14" preserveAspectRatio="none" class="-my-1 block h-3.5 w-full text-line-strong" aria-hidden="true">
                        <path d="M75 0 L75 14 M225 0 L225 14 M75 7 L225 7" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" />
                    </svg>
                    <div class="grid grid-cols-2 gap-1.5">
                        <span :class="BOX" class="justify-center"><Icon name="database" />{{ t(`sandbox.discoverDetail.trustHint.storage`) }}</span>
                        <span :class="BOX" class="justify-center"><Icon name="globe" />{{ t(`sandbox.discoverDetail.trustHint.network`) }}</span>
                    </div>
                    <span class="flex items-center justify-center gap-1 text-2xs" :class="toneInk(`warning`)">
                        <Icon name="unlock" />{{ t(`sandbox.discoverDetail.trustHint.shared`) }}
                    </span>
                </figure>
                <!-- Out of the page: the sandbox calls, the only ones the manifest gates. -->
                <div class="flex flex-wrap items-center gap-1.5">
                    <span :class="LANE">{{ t(`sandbox.discoverDetail.trustHint.sandboxCalls`) }}</span>
                    <span :class="BOX"><Icon name="shield" :class="toneInk(`success`)" />{{ t(`sandbox.discoverDetail.trustHint.manifest`) }}</span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="BOX"><Icon name="server" />{{ t(`sandbox.discoverDetail.trustHint.sandbox`) }}</span>
                    <span class="flex items-center gap-1 text-2xs" :class="toneInk(`success`)"
                        ><Icon name="lock" />{{ t(`sandbox.discoverDetail.trustHint.gated`) }}</span
                    >
                </div>
            </template>

            <!-- The run behind an automated check: the one thing here a reader can go and look up. -->
            <span v-if="hint.kind !== `isolation`" class="flex items-center gap-2 text-muted">
                <Icon name="history" class="shrink-0 text-subtle" />
                <span class="min-w-0 truncate"
                    >{{ t(`sandbox.discoverDetail.trustHint.run`) }} <span class="font-mono text-content">{{ hint.run }}</span></span
                >
            </span>
        </div>
    </InfoHint>
</template>
