<!-- What a person said yes to and is still to happen (features/asks/answeredAsks.ts): a post with a time, an action waiting its
     turn. Up next, a row that opens to all of them, each opening to where it is held back or given another time. -->
<script setup lang="ts">
import { Fold } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { DRAFTS_AT_REST, DRAFTS_STEP } from "../../../../models/fleet/batches/upcoming";
import type { AnsweredRow } from "../../../asks/answeredAsks";
import AnsweredRows from "../../../asks/AnsweredRows.vue";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import { BATCH_PRESS } from "./batchPress";
import { useStandingWords } from "./standingWords";

const { rows, fit = `full`, now, alone = false, row } = defineProps<{
    rows: readonly AnsweredRow[];
    fit?: CardFit;
    now: number;
    alone?: boolean;
    /** The one that stands open from the start, by its key. */
    row?: string | undefined;
}>();

const t = useT();
const { goesAt } = useStandingWords();

const whole = computed(() => fit === `full` || fit === `compact`);
// Alone on a page of its own (native/BoardCardScreen.vue) it stands open.
const opened = ref(alone);
const room = ref(DRAFTS_STEP);
const read = ref(row);
const shown = computed(() => rows.slice(0, opened.value ? room.value : DRAFTS_AT_REST));
const end = ({ ask }: AnsweredRow): string => ask.says ?? goesAt(ask.at ?? 0, now);
const more = (): void => {
    if (opened.value) {
        room.value += DRAFTS_STEP;
    }
    opened.value = true;
};
</script>

<template>
    <Fold
        v-model:open="opened"
        class="w-full text-left"
        :folds="whole && rows.length > DRAFTS_AT_REST"
        :head="BATCH_PRESS"
        :body="whole ? `flex min-w-0 flex-col pb-2 pl-10 pr-3` : ``"
        :drawn="shown.length"
        data-fit-unit
        role="group"
        :aria-label="t(`agents.activeGroups.settled`)"
    >
        <template #head>
            <BatchHead
                icon="approvals"
                :title="t(`agents.batches.aheadCount`, { count: rows.length }, rows.length)"
                :words="rows[0] === undefined ? `` : end(rows[0])"
                :row="whole"
                :fit="fit"
                :class="whole && rows.length <= DRAFTS_AT_REST ? `px-3 py-2 pointer-coarse:py-3` : ``"
            />
        </template>
        <AnsweredRows v-if="whole" v-model:read="read" class="w-full" :rows="shown" :more="rows.length - shown.length" :end="end" @more="more" />
    </Fold>
</template>
