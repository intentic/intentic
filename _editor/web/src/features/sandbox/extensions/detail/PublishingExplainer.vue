<script setup lang="ts">
import { Icon, type IconName, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { BOX, BOX_GOOD } from "../../../../components/explainerAtoms";

// The (i) beside "Publishing": the road from a workspace folder to something any sandbox can install, drawn as a rail
// of four stops, since it is a sequence and a commit is where it ends. Checks read the files and never run them
// (extension-readiness.ts); a failure stops the road there, a warning is the author's call (ExtensionPublishing.vue,
// `publishable`); then an agent pushes and reports the commit (extensionBrief.ts, publishBrief).

const t = useT();

// A check's three outcomes, in the marks the rows above draw them with.
const VERDICTS = computed((): readonly { key: string; icon: IconName; tone: `success` | `warning` | `danger`; label: string }[] => [
    { key: `passes`, icon: `check-circle`, tone: `success`, label: t(`sandbox.extensionRow.publishingExplainer.passes`) },
    { key: `yourCall`, icon: `exclamation-triangle`, tone: `warning`, label: t(`sandbox.extensionRow.publishingExplainer.yourCall`) },
    { key: `stops`, icon: `times`, tone: `danger`, label: t(`sandbox.extensionRow.publishingExplainer.stops`) },
]);

const STOP = `grid size-5 shrink-0 place-items-center rounded-full border text-2xs`;
const VERDICT = (tone: `success` | `warning` | `danger`): string =>
    toneTint(tone, `soft`, `inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs text-content`);
</script>

<template>
    <InfoHint :label="t(`sandbox.extensionRow.publishing`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.extensionRow.publishingExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Each stop: its node on the rail, the rail on to the next, and what happens there. -->
                <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
                    <span class="flex flex-col items-center">
                        <span :class="STOP" class="border-line bg-card text-subtle"><Icon name="folder-open" /></span>
                        <span class="min-h-2 w-px flex-1 bg-line-strong" />
                    </span>
                    <span class="flex min-w-0 flex-wrap items-center gap-1.5 pb-3 pt-0.5">
                        <span class="text-content">{{ t(`sandbox.extensionRow.publishingExplainer.files`) }}</span>
                        <!-- File names, which no language translates. -->
                        <span :class="BOX" class="font-mono">intentic-extension.json</span>
                        <span :class="BOX" class="font-mono">dist/</span>
                    </span>

                    <span class="flex flex-col items-center">
                        <span :class="STOP" class="border-line bg-card text-subtle"><Icon name="list-check" /></span>
                        <span class="min-h-2 w-px flex-1 bg-line-strong" />
                    </span>
                    <span class="flex min-w-0 flex-col gap-1.5 pb-3 pt-0.5">
                        <span class="flex items-center gap-1.5 text-content">
                            {{ t(`sandbox.extensionRow.publishingExplainer.checked`) }}
                            <span class="flex items-center gap-1 text-2xs text-subtle"
                                ><Icon name="eye" />{{ t(`sandbox.extensionRow.publishingExplainer.neverRun`) }}</span
                            >
                        </span>
                        <span class="flex flex-wrap gap-1">
                            <span v-for="verdict in VERDICTS" :key="verdict.key" :class="VERDICT(verdict.tone)">
                                <Icon :name="verdict.icon" :class="toneInk(verdict.tone)" />{{ verdict.label }}
                            </span>
                        </span>
                    </span>

                    <span class="flex flex-col items-center">
                        <span :class="STOP" class="border-line bg-card text-subtle"><Icon name="robot" /></span>
                        <span class="min-h-2 w-px flex-1 bg-line-strong" />
                    </span>
                    <span class="flex min-w-0 items-center gap-1.5 pb-3 pt-0.5 text-content">
                        {{ t(`sandbox.extensionRow.publishingExplainer.pushes`) }}
                        <Icon name="upload" class="text-subtle" />
                    </span>

                    <span class="flex flex-col items-center">
                        <span :class="[STOP, toneTint(`success`, `strong`), toneInk(`success`)]"><Icon name="git-branch" /></span>
                    </span>
                    <span class="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5">
                        <span class="text-content">{{ t(`sandbox.extensionRow.publishingExplainer.commit`) }}</span>
                        <span :class="BOX_GOOD" class="font-mono">3f9c2a1</span>
                    </span>
                </div>
                <figcaption class="mt-2 text-2xs text-subtle">{{ t(`sandbox.extensionRow.publishingExplainer.sample`) }}</figcaption>
            </figure>
        </div>
    </InfoHint>
</template>
