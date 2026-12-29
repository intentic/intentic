<script setup lang="ts">
import { Icon, InfoHint, toneDot } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";

// The (i) beside "Runs in the background": what the engine is and what the two controls under it do to it, drawn rather
// than told. The engine as a layer in a stack, Windows at the bottom, WSL on it (tagged with the name Task Manager gives
// its memory, VmmemWSL), the engine on WSL, this computer's sandboxes on top: stop the engine and what is above it stops
// too. Then the one rule worth a picture: Stop now holds the engine stopped until Start, whatever Keep running is set to.
// The tray menu, which stops and starts them too, as a footnote.
// The editor's explainer cards draw with _editor/web's explainerAtoms; this window cannot import from there, so the two
// it needs are restated here in the same classes.

const t = useT();
defineProps<{ label: string }>();

const BOX = `inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
const LANE = `text-2xs font-medium text-subtle`;
// One layer of the stack: a band the width of the figure.
const LAYER = `flex h-6 min-w-0 items-center gap-1.5 rounded-sm px-2 text-2xs`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`desktop.background.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- The stack, top to bottom: what runs on what. Product names, the same in every language. -->
                <div class="flex flex-col gap-0.5">
                    <div class="grid grid-cols-2 gap-0.5">
                        <span v-for="n in 2" :key="n" :class="LAYER" class="border border-line bg-card text-content">
                            <Icon name="box" class="shrink-0 text-subtle" /><span class="truncate">{{
                                t(`desktop.background.explainer.sandbox`)
                            }}</span>
                        </span>
                    </div>
                    <span :class="LAYER" class="bg-primary-tint font-medium text-content">
                        <Icon name="cog" class="shrink-0" /><span class="truncate">{{ t(`desktop.background.explainer.engine`) }}</span>
                        <span :class="toneDot(`success`)" class="ml-auto size-1.5 shrink-0 rounded-full" />
                    </span>
                    <span :class="LAYER" class="bg-muted/25 text-content">
                        <Icon name="linux" class="shrink-0 text-subtle" />WSL
                        <span class="ml-auto flex min-w-0 items-center gap-1 text-[0.625rem] text-subtle">
                            <Icon name="memory" class="shrink-0" /><span class="truncate">{{ t(`desktop.background.now.memoryNote`) }}</span>
                        </span>
                    </span>
                    <span :class="LAYER" class="bg-muted/10 text-muted"><Icon name="windows" class="shrink-0 text-subtle" />Windows</span>
                </div>

                <!-- Stop now outranks Keep running: stopped from the press until Start. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`desktop.background.explainer.outranks`) }}</span>
                    <div class="flex min-w-0 items-center gap-1.5">
                        <span :class="BOX"><Icon name="stop" class="text-subtle" />{{ t(`desktop.background.stopNow`) }}</span>
                        <span class="flex min-w-0 flex-1 items-center gap-1">
                            <span class="h-px min-w-3 flex-1 border-t border-dashed border-line-strong" />
                            <span class="flex min-w-0 items-center gap-1 text-2xs text-muted">
                                <span class="size-1.5 shrink-0 rounded-full bg-content/25" /><span class="truncate">{{
                                    t(`desktop.background.now.held.stopped`)
                                }}</span>
                            </span>
                            <span class="h-px min-w-3 flex-1 border-t border-dashed border-line-strong" />
                        </span>
                        <span :class="BOX"><Icon name="play" class="text-subtle" />{{ t(`desktop.background.start`) }}</span>
                    </div>
                    <span class="flex min-w-0 items-center gap-1 text-2xs text-subtle">
                        <Icon name="ban" class="shrink-0" />
                        <span class="truncate line-through"
                            >{{ t(`desktop.background.keepRunning`) }}: {{ t(`desktop.background.mode.always`) }}</span
                        >
                    </span>
                </div>
            </figure>

            <p class="m-0 flex min-w-0 items-center gap-1.5 text-muted">
                <Icon name="bars" class="shrink-0 text-subtle" />
                <span>{{ t(`desktop.background.explainer.tray`) }}</span>
            </p>
        </div>
    </InfoHint>
</template>
