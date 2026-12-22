<!-- What a conversation armed on itself, a condition watch or a loop, as one row in the page's grammar: what it waits for, then when · what runs | how long. -->
<script setup lang="ts">
import { type ActionItem, formatDateTime, formatElapsed, Icon, OverflowActions, Row, ui, useDevice } from "@intentic/extension-ui";
import { computed } from "vue";
import { lastsWords } from "../axes/axesWords";
import { nextIn } from "../cronSchedule";
import { t } from "../i18n.js";
import { headlineOf, type Standing } from "./standing";

// Two lines like a saved automation's row (AutomationRow.vue): what it is about, then when it acts and what runs, with
// how long it lasts where an automation's row says where it stands. It has no drawer: everything it is lives in its
// conversation, which the row opens. No switch either: a watch is stopped, a loop told its round in flight is the last.

const props = defineProps<{ standing: Standing; busy?: boolean; ending?: boolean }>();
const emit = defineEmits<{ open: []; stop: [] }>();

const headline = computed(() => headlineOf(props.standing));
const timed = computed(() => props.standing.kind === `watch` && props.standing.once);
const when = computed(() => {
    if (props.standing.kind === `loop`) {
        return t(`axes.untilDone`);
    }
    return props.standing.once
        ? formatDateTime(props.standing.deadlineAt)
        : t(`standing.checksEvery`, { every: formatElapsed(props.standing.intervalSeconds) });
});
const runs = computed(() => t(`automationRow.continues`, { conversation: props.standing.conversation }));
// A loop's "until done" is already its when: where it stands is its round. A watch's deadline is the clock at the row's
// end, so its line says only that it ends when it fires.
const lasts = computed(() => {
    if (props.standing.kind === `watch`) {
        const axes = props.standing.axes;
        return lastsWords({ when: axes.when, runs: axes.runs, lasts: axes.lasts });
    }
    return props.ending ? t(`standing.lastRound`) : t(`standing.round`, { n: props.standing.iteration, max: props.standing.maxIterations });
});
const deadline = computed(() => (props.standing.kind === `watch` ? props.standing.deadlineAt : undefined));
const stopLabel = computed(() => (timed.value ? t(`standing.callOff`) : props.standing.kind === `watch` ? t(`standing.stopWatch`) : t(`standing.stopLoop`)));

const VERB = ui.iconButton(`md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100`);
const { mobile } = useDevice();
const verbs = computed((): ActionItem[] => [
    { id: `open`, label: t(`standing.open`), icon: `comments`, run: () => emit(`open`) },
    ...(props.ending === true ? [] : [{ id: `stop`, label: stopLabel.value, icon: `stop` as const, disabled: props.busy === true, run: () => emit(`stop`) }]),
]);
</script>

<template>
    <Row class="group/row @container">
        <template #lead="{ mark, iconClass }">
            <span class="flex shrink-0 items-center justify-center rounded-md bg-overlay text-muted" :style="{ width: `${mark}px`, height: `${mark}px` }">
                <Icon :name="timed ? `clock` : standing.kind === `watch` ? `eye` : `repeat`" :class="iconClass" />
            </span>
        </template>

        <template #title>
            <span class="block truncate text-content">{{ headline }}</span>
        </template>

        <template #description>
            <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="shrink-0">{{ when }}</span>
                <span class="min-w-0 truncate">· {{ runs }}</span>
                <!-- Short, so it keeps its words and the conversation's title gives way. -->
                <span class="hidden shrink-0 items-center gap-2 text-subtle @xl:flex" aria-hidden="true">
                    <span class="h-2.5 w-px shrink-0 bg-line-strong"></span>
                    <span>{{ lasts }}</span>
                </span>
            </span>
        </template>

        <!-- The one clock it has: when a watch gives up and wakes its conversation anyway. -->
        <template #meta>
            <span
                v-if="deadline !== undefined"
                class="hidden w-12 shrink-0 truncate text-right @xl:block"
                v-tooltip.top="timed ? undefined : t(`standing.deadline`, { at: formatDateTime(deadline) })"
            >
                {{ nextIn(deadline) }}
            </span>
        </template>

        <template #control>
            <OverflowActions v-if="mobile" :actions="verbs" :header="headline" />
            <template v-else>
                <button
                    type="button"
                    :class="VERB"
                    :aria-label="t(`standing.openNamed`, { conversation: standing.conversation })"
                    v-tooltip.top="t(`standing.open`)"
                    @click="emit(`open`)"
                >
                    <Icon name="comments" class="text-xs" />
                </button>
                <span class="flex w-6 shrink-0 items-center justify-center">
                    <button v-if="!ending" type="button" :class="VERB" :disabled="busy" :aria-label="stopLabel" v-tooltip.top="stopLabel" @click="emit(`stop`)">
                        <Icon name="stop" class="text-xs" />
                    </button>
                </span>
            </template>
        </template>
    </Row>
</template>
