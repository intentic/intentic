<!-- Tonight's agents (sandbox-contract schemas/findings.ts): what was found through the day, one line each, with a press that
     leaves one out, and when they start. Up next, a row that opens. -->
<script setup lang="ts">
import type { Findings, FindingsStart } from "@intentic/sandbox-contract/schemas/findings";
import { Button, Icon, ui } from "@intentic/ui";
import { messageOr } from "@intentic/ui/async";
import { formatAge } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { leaveFinding, startFindingsNow, timeFindings } from "../../../../models/fleet/batches/useFindings";
import FindingsTime from "../../../../parts/fleet/FindingsTime.vue";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import { useStandingWords } from "./standingWords";

const { findings, fit = `full`, now } = defineProps<{ findings: Findings; fit?: CardFit; now: number }>();

const t = useT();
const { can } = useAccess();
const sets = computed(() => can(`findings.leave`));
const { goesAt } = useStandingWords();

const whole = computed(() => fit === `full` || fit === `compact`);
const opened = ref(false);
const starting = computed(() => findings.waiting.filter(({ left }) => !left).length);
const words = computed(() => {
    if (starting.value === 0) {
        return t(`agents.batches.allLeftOut`);
    }
    return findings.nextAt === undefined ? t(`agents.batches.soon`) : goesAt(findings.nextAt, now);
});

const refused = ref<string | undefined>(undefined);
const press = async (done: Promise<void>): Promise<void> => {
    refused.value = undefined;
    try {
        await done;
    } catch (error) {
        refused.value = messageOr(error, t(`agents.batches.notSet`));
    }
};
const time = (start: FindingsStart): Promise<void> => press(timeFindings(start));
</script>

<template>
    <div class="flex w-full min-w-0 flex-col text-left" data-fit-unit role="group" :aria-label="t(`agents.batches.findings`)">
        <BatchHead v-model:open="opened" icon="moon" :title="t(`agents.batches.findingsCount`, { count: starting }, starting)" :words="words" :folds="whole" :fit="fit" />
        <div v-if="whole && opened" class="flex min-w-0 flex-col gap-2 px-3 pb-3 pl-10">
            <ul class="flex flex-col">
                <li v-for="one in findings.waiting" :key="one.id" class="flex min-w-0 items-center gap-2 text-xs" :class="one.left ? `text-subtle` : `text-content`">
                    <component
                        :is="one.url === undefined ? `span` : `a`"
                        :href="one.url"
                        :target="one.url === undefined ? undefined : `_blank`"
                        rel="noreferrer"
                        class="min-w-0 flex-1 truncate py-1"
                        :class="[one.left ? `line-through` : ``, one.url === undefined ? `` : `underline-offset-2 hover:underline`]"
                        v-tooltip.top="one.title"
                        >{{ one.title }}</component
                    >
                    <span class="shrink-0 text-2xs tabular-nums text-subtle">{{ formatAge(one.since) }}</span>
                    <button
                        v-if="sets"
                        type="button"
                        :class="ui.iconButton({ size: `xs` }, `shrink-0`)"
                        :aria-label="one.left ? t(`agents.batches.takeBack`, { title: one.title }) : t(`agents.batches.leaveOut`, { title: one.title })"
                        v-tooltip.top="one.left ? t(`agents.batches.takeBackShort`) : t(`agents.batches.leaveOutShort`)"
                        @click="press(leaveFinding(one.id, !one.left))"
                    >
                        <Icon :name="one.left ? `undo` : `times`" class="text-2xs" />
                    </button>
                </li>
            </ul>
            <p v-if="refused !== undefined" class="select-text text-2xs text-warning" role="alert">{{ refused }}</p>
            <div v-if="sets" class="-ml-1.5 flex flex-wrap items-center justify-between gap-2">
                <FindingsTime :start="findings.start" @set="time" />
                <Button v-if="starting > 0" size="small" tier="boring" thumb @click="press(startFindingsNow())">{{ t(`agents.batches.startNow`) }}</Button>
            </div>
        </div>
    </div>
</template>
