<!-- What was done on a person's yes (features/asks/answeredAsks.ts), as the rows of its panel at Finished's foot
     (view/laneGroups.ts `settled`), whose head names and folds them: the posts that went out and the actions carried out,
     each opening to its report. On a board too narrow for rows, how many there are, which opens them on a page of their own. -->
<script setup lang="ts">
import { formatAge } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { DRAFTS_STEP } from "../../../../models/fleet/batches/upcoming";
import { navigation } from "../../../../workbench/navigation/navigation";
import { type AnsweredRow, SETTLED } from "../../../asks/answeredAsks";
import AnsweredRows from "../../../asks/AnsweredRows.vue";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";

const { rows, fit = `full`, now, row } = defineProps<{
    rows: readonly AnsweredRow[];
    fit?: CardFit;
    now: number;
    /** The one that stands open from the start, by its key. */
    row?: string | undefined;
}>();

const t = useT();
const whole = computed(() => fit === `full` || fit === `compact`);
// What a reader looks back at is the last of it.
const RECENT = 10;
const room = ref(row === undefined ? RECENT : Math.max(RECENT, rows.findIndex(({ key }) => key === row) + 1));
const read = ref(row);
const end = ({ ask }: AnsweredRow): string | undefined => ask.says ?? (ask.at === undefined ? undefined : formatAge(ask.at, now));
</script>

<template>
    <AnsweredRows
        v-if="whole"
        v-model:read="read"
        class="px-3 pb-2 pt-1"
        :rows="rows.slice(0, room)"
        :more="Math.max(0, rows.length - room)"
        :end="end"
        data-fit-unit
        data-board-settled
        @more="room += DRAFTS_STEP"
    />
    <BatchHead
        v-else
        icon="approvals"
        :title="t(`agents.activeGroups.settled`)"
        :words="String(rows.length)"
        :fit="fit"
        links
        data-fit-unit
        data-board-settled
        @press="void navigation().push(here(page.boardCard(SETTLED)))"
    />
</template>
