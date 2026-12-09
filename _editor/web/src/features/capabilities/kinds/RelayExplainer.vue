<script setup lang="ts">
import { Icon, InfoHint, toneDot, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, LANE } from "../../../components/explainerAtoms";

// The (i) beside a connector's "Background process": what the gateway under it is for, drawn rather than told. A relay
// connector (Discord, email) keeps one process running that hears the service and hands each event to the agent
// (useBackgroundProcesses); drawn twice, running with events crossing, then stalled with nothing reaching the agent and the
// row's own Restart beside it, which is the one thing the reader does here.

const t = useT();
defineProps<{ label: string }>();

// The process as its row draws it: a state dot, then its name.
const PROCESS = `inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs`;
// An event on its way, as a small envelope on the line.
const EVENT = `grid size-4 shrink-0 place-items-center rounded-sm border border-line bg-card text-[0.5rem] text-muted`;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`capabilities.capabilities.relayExplainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Running: the connection's events cross the process to the agent. -->
                <span :class="LANE">{{ t(`capabilities.capabilities.relayExplainer.whileRunning`) }}</span>
                <div class="flex min-w-0 flex-wrap items-center gap-1">
                    <span :class="BOX"><Icon name="plug" class="text-subtle" />{{ t(`capabilities.capabilities.relayExplainer.connection`) }}</span>
                    <span :class="EVENT"><Icon name="envelope" /></span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="PROCESS" class="min-w-0 border-line bg-card text-content">
                        <span :class="toneDot(`success`)" class="size-1.5 shrink-0 rounded-full" />
                        <span class="truncate">{{ t(`capabilities.capabilities.backgroundProcess`) }}</span>
                    </span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <span :class="EVENT"><Icon name="envelope" /></span>
                    <span :class="BOX"><Icon name="robot" class="text-subtle" />{{ t(`capabilities.capabilities.relayExplainer.agent`) }}</span>
                </div>

                <!-- Stopped responding: nothing reaches the agent until it is restarted. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`capabilities.capabilities.relayExplainer.stalled`) }}</span>
                    <div class="flex min-w-0 flex-wrap items-center gap-1">
                        <span :class="BOX"
                            ><Icon name="plug" class="text-subtle" />{{ t(`capabilities.capabilities.relayExplainer.connection`) }}</span
                        >
                        <span :class="EVENT"><Icon name="envelope" /></span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="[PROCESS, toneInk(`warning`)]" class="min-w-0 border-dashed border-line-strong">
                            <span class="size-1.5 shrink-0 rounded-full bg-content/25" />
                            <span class="truncate">{{ t(`capabilities.capabilities.stopped`) }}</span>
                        </span>
                        <Icon name="times" :class="ARROW" />
                        <span :class="BOX_FADED"><Icon name="robot" />{{ t(`capabilities.capabilities.relayExplainer.agent`) }}</span>
                    </div>
                    <span class="flex items-center gap-1.5 text-2xs text-muted">
                        <span :class="BOX"><Icon name="refresh" class="text-subtle" />{{ t(`ui.action.restart`) }}</span>
                        {{ t(`capabilities.capabilities.relayExplainer.restart`) }}
                    </span>
                </div>
            </figure>
        </div>
    </InfoHint>
</template>
