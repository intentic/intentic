<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneInk, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { LANE } from "../../../../components/explainerAtoms";

// The (i) beside "Who reads whose conversations": what private means, drawn as a seal. The app, every agent and your own
// agent each reach for a private conversation and stop at the seal line above it; opening one anyway rings its author
// (seal-open.ts tells them at once). On a sandbox that runs on the owner's own machine (`hosted` false, schemas/seal.ts)
// the conversation sits on that machine's disk, and a shell there reaches the files from below, past the seal: drawn
// only then, in the warning hue, since it is the one way round the seal. A sample conversation, and the caption says so.

const { hosted, sealed = 0 } = defineProps<{
    hosted: boolean;
    /** How many conversations are private now. */
    sealed?: number;
}>();
const t = useT();

const KEPT_OUT = computed(
    () =>
        [
            { key: `app`, icon: `window-maximize`, label: t(`sandbox.sealHouse.explainer.app`) },
            { key: `agents`, icon: `subagents`, label: t(`sandbox.sealHouse.explainer.agents`) },
            { key: `yours`, icon: `robot`, label: t(`sandbox.sealHouse.explainer.yours`) },
        ] as const,
);

const SEALED = toneInk(`primary`);
const SHELL = toneTint(`warning`, `strong`, `inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs text-content`);
</script>

<template>
    <InfoHint :label="t(`sandbox.dataProtection.about`, { name: t(`sandbox.sealHouse.title`) })" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.sealHouse.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Who reaches for it: three columns, each stopped by a cross at the seal line. -->
                <div class="grid grid-cols-3 gap-1.5">
                    <span v-for="who in KEPT_OUT" :key="who.key" class="flex min-w-0 flex-col items-center">
                        <span
                            class="flex w-full min-w-0 flex-col items-center gap-1 rounded-md border border-line bg-card px-1 py-1.5 text-center text-2xs leading-tight text-content"
                        >
                            <Icon :name="who.icon" class="text-subtle" />
                            {{ who.label }}
                        </span>
                        <span class="h-2.5 w-px bg-line-strong" />
                        <Icon name="times" class="text-2xs text-subtle" />
                    </span>
                </div>

                <!-- The seal line, and the conversation under it. -->
                <div class="flex items-center gap-1.5">
                    <span class="h-0 flex-1 border-t border-dashed border-line-strong" />
                    <Icon name="lock" :class="SEALED" />
                    <span class="h-0 flex-1 border-t border-dashed border-line-strong" />
                </div>
                <div class="flex flex-col gap-1.5 rounded-lg border border-line bg-card p-2 shadow-sm">
                    <span class="flex min-w-0 items-center gap-1.5">
                        <Icon name="lock" :class="SEALED" class="shrink-0 text-2xs" />
                        <span class="min-w-0 truncate text-2xs font-medium text-content">{{ t(`sandbox.sealHouse.explainer.sampleTitle`) }}</span>
                    </span>
                    <span class="flex items-start gap-1.5">
                        <Avatar :size="16" name="Maya" :hue="200" />
                        <span class="flex flex-1 flex-col gap-1 pt-1" aria-hidden="true">
                            <span class="h-1.5 w-4/5 rounded-full bg-line-strong" />
                            <span class="h-1.5 w-1/2 rounded-full bg-line" />
                        </span>
                    </span>
                </div>

                <!-- Opening it anyway is never silent. -->
                <div class="flex min-w-0 items-center gap-1.5 text-2xs text-muted">
                    <Icon name="unlock" class="shrink-0 text-subtle" />
                    <span class="shrink-0">{{ t(`sandbox.sealHouse.explainer.opened`) }}</span>
                    <Icon name="arrow-right" class="shrink-0 text-subtle" />
                    <Avatar :size="14" name="Maya" :hue="200" />
                    <span class="min-w-0 truncate text-content">{{ t(`sandbox.sealHouse.explainer.authorTold`) }}</span>
                </div>

                <!-- Only on the owner's own machine: the disk under it all, and a shell there that reads it from below. -->
                <div v-if="!hosted" class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.sealHouse.explainer.ownMachine`) }}</span>
                    <div class="flex min-w-0 items-center gap-1.5">
                        <span :class="SHELL"><Icon name="terminal" :class="toneInk(`warning`)" />{{ t(`sandbox.sealHouse.explainer.shell`) }}</span>
                        <Icon name="arrow-right" class="shrink-0 text-2xs text-subtle" />
                        <span
                            class="flex min-w-0 flex-1 items-center gap-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content"
                        >
                            <Icon name="database" class="shrink-0 text-subtle" />
                            <span class="min-w-0 leading-tight">{{ t(`sandbox.sealHouse.explainer.disk`) }}</span>
                            <Icon name="eye" :class="toneInk(`warning`)" class="ms-auto shrink-0" />
                        </span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.sealHouse.explainer.sample`) }}</figcaption>
            </figure>
            <p v-if="sealed > 0" class="m-0 text-muted">{{ t(`sandbox.sealHouse.count`, { count: sealed }, sealed) }}</p>
        </div>
    </InfoHint>
</template>
