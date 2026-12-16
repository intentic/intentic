<script setup lang="ts">
import { localModelGb } from "@intentic/capability-catalog";
import { windowWord } from "@intentic/sandbox-contract/models/endpoints/window-rungs";
import {
    LOCAL_MODEL_KV_BYTES_PER_TOKEN,
    LOCAL_MODEL_WINDOW_DEFAULT,
    LOCAL_MODEL_WINDOWS,
} from "@intentic/sandbox-contract/schemas/capabilities";
import { Icon, InfoHint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { AREA_GOOD, BOX_FADED, FIGURE, LANE } from "../../../components/explainerAtoms";

// The (i) beside "In this sandbox": the one rule that decides what a local model can do, drawn. The window a model is
// served with is memory on top of its weights, a bar per rung growing as the rung does, and the rungs under the one an
// agent turn needs only suit quick jobs. Every figure is the contract's own (the rungs, the per-token cache rate, the
// floor), so the drawing cannot drift from what a start is priced on. Then three facts, each a glyph and a few words.

const t = useT();
const { label } = defineProps<{ label: string }>();

const floor = Number(LOCAL_MODEL_WINDOW_DEFAULT);
const largest = Math.max(...LOCAL_MODEL_WINDOWS.map(Number));
// The tallest bar's height in px: the largest rung's cache, the rest in proportion, so the doubling is seen.
const TALLEST = 36;
const RUNGS = LOCAL_MODEL_WINDOWS.map(Number).map((tokens) => ({
    tokens,
    window: windowWord(tokens),
    memory: localModelGb(tokens * LOCAL_MODEL_KV_BYTES_PER_TOKEN),
    height: Math.max(3, Math.round((tokens / largest) * TALLEST)),
    chats: tokens >= floor,
}));
const quickSpan = RUNGS.filter((rung) => !rung.chats).length;
</script>

<template>
    <InfoHint :label wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`connect.localModels.explainer.title`) }}</p>

            <figure :class="FIGURE">
                <span :class="LANE">{{ t(`connect.localModels.explainer.lane`, { window: windowWord(floor) }) }}</span>
                <!-- One column per rung: its cache as a bar, its window, the memory it adds; then which job each side suits. -->
                <div class="grid items-end gap-x-1.5 gap-y-1" :style="{ gridTemplateColumns: `repeat(${RUNGS.length}, minmax(0, 1fr))` }">
                    <span
                        v-for="rung in RUNGS"
                        :key="`bar-${rung.tokens}`"
                        class="w-full rounded-sm"
                        :class="rung.chats ? `bg-success` : `bg-content/25`"
                        :style="{ height: `${rung.height}px` }"
                    />
                    <span v-for="rung in RUNGS" :key="`window-${rung.tokens}`" class="text-center text-2xs font-medium text-content">{{ rung.window }}</span>
                    <span v-for="rung in RUNGS" :key="`memory-${rung.tokens}`" class="text-center text-[0.625rem] tabular-nums text-subtle"
                        >+{{ rung.memory }}</span
                    >
                    <span :class="BOX_FADED" class="mt-1 justify-center" :style="{ gridColumn: `span ${quickSpan}` }"
                        ><Icon name="bolt" />{{ t(`connect.localModelLane.jobQuick`) }}</span
                    >
                    <span
                        :class="AREA_GOOD"
                        class="mt-1 inline-flex items-center justify-center gap-1 rounded-md px-1.5 py-0.5 text-2xs"
                        :style="{ gridColumn: `span ${RUNGS.length - quickSpan}` }"
                        ><Icon name="comments" />{{ t(`connect.localModelLane.jobChats`) }}</span
                    >
                </div>
            </figure>

            <div class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1.5">
                <Icon name="bolt" class="text-subtle" aria-hidden="true" />
                <span class="text-muted">
                    <span class="me-1 font-medium text-content">{{ t(`connect.localModelLane.jobQuick`) }}</span>{{ t(`connect.localModels.explainer.quick`) }}
                </span>
                <Icon name="lock" class="text-subtle" aria-hidden="true" />
                <span class="text-muted">{{ t(`connect.localModels.explainer.private`) }}</span>
                <Icon name="cpu" class="text-subtle" aria-hidden="true" />
                <span class="text-muted">{{ t(`connect.localModels.explainer.cpuOnly`) }}</span>
            </div>
        </div>
    </InfoHint>
</template>
