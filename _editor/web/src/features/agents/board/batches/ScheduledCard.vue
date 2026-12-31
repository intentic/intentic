<!-- The runs automations have booked for an agent (models/fleet/batches/upcoming.ts): the next few on the board, the rest and
     what each is told a press away. Up next, a row that opens. They are set on the Automations page. -->
<script setup lang="ts">
import { Fold, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { sandboxNow } from "../../../../models/agent-status/sandboxClock";
import { SOON_MS } from "../../../../models/fleet/batches/backlogStanding";
import { DRAFTS_AT_REST, DRAFTS_STEP, type ScheduledRun } from "../../../../models/fleet/batches/upcoming";
import { navigation } from "../../../../workbench/navigation/navigation";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import { BATCH_PRESS } from "./batchPress";
import DraftList from "./DraftList.vue";
import { useStandingWords } from "./standingWords";

const { runs, fit = `full`, now, alone = false } = defineProps<{ runs: readonly ScheduledRun[]; fit?: CardFit; now: number; alone?: boolean }>();

const t = useT();
const { goesAt } = useStandingWords();

const whole = computed(() => fit === `full` || fit === `compact`);
// Alone on a page of its own (native/BoardCardScreen.vue) it stands open.
const opened = ref(alone);
const room = ref(DRAFTS_STEP);
// One that looks first may find nothing to do.
const goes = ({ at, checks }: ScheduledRun): string => {
    const when = goesAt(at, now);
    return checks && at - sandboxNow(now) > SOON_MS ? t(`agents.batches.checks`, { when }) : when;
};
const drafts = computed(() => runs.slice(0, opened.value ? room.value : DRAFTS_AT_REST).map((run) => ({ ...run, end: goes(run) })));
const more = (): void => {
    if (opened.value) {
        room.value += DRAFTS_STEP;
    }
    opened.value = true;
};
const words = computed(() => (runs[0] === undefined ? `` : goesAt(runs[0].at, now)));
</script>

<template>
    <Fold
        v-model:open="opened"
        class="w-full text-left"
        :folds="whole"
        :head="BATCH_PRESS"
        :body="whole ? `flex min-w-0 flex-col items-start gap-1.5 pb-2 pl-10 pr-3` : ``"
        :drawn="drafts.length"
        data-fit-unit
        role="group"
        :aria-label="t(`agents.batches.scheduled`)"
    >
        <template #head>
            <BatchHead icon="automations" :title="t(`agents.batches.scheduledCount`, { count: runs.length }, runs.length)" :words="words" :row="whole" :fit="fit" />
        </template>
        <template v-if="whole">
            <DraftList class="w-full" :drafts="drafts" :more="runs.length - drafts.length" names @more="more" />
            <button v-if="opened" type="button" :class="ui.textButton({ size: `xs` })" @click="navigation().push(here(page.extension(`automations`)))">{{ t(`agents.batches.openAutomations`) }}</button>
        </template>
    </Fold>
</template>
