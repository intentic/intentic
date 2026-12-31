<!-- Findings as rows of the board (OwedRow.vue), the worst first: a few at rest, the rest a press away, and every match under a
     search. The card of those that need the reader holds one of these, and the panel of those that can wait another. -->
<script setup lang="ts">
import { Fold, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { DRAFTS_AT_REST, DRAFTS_STEP } from "../../../../models/fleet/batches/upcoming";
import type { InboxRow } from "../../../inbox/inboxSources";
import OwedRow from "./OwedRow.vue";

const { rows, now, query = ``, matchCase = false } = defineProps<{ rows: readonly InboxRow[]; now: number; query?: string; matchCase?: boolean }>();

const t = useT();
const room = ref(DRAFTS_AT_REST);
const shown = computed(() => (query === `` ? rows.slice(0, room.value) : rows));
const more = computed(() => rows.length - shown.value.length);
const press = ui.textButton({ tone: `quiet`, size: `xs` }, `ml-7 self-start`);
</script>

<template>
    <Fold :drawn="room" body="flex min-w-0 flex-col gap-2">
        <ul class="flex flex-col gap-2.5 pointer-coarse:gap-0" data-fold-rows>
            <OwedRow v-for="row in shown" :key="row.key" :row="row" :now="now" :query="query" :match-case="matchCase" />
        </ul>
        <button v-if="more > 0" type="button" :class="press" @click="room += DRAFTS_STEP">{{ t(`agents.batches.more`, { count: more }) }}</button>
        <button v-else-if="query === `` && rows.length > DRAFTS_AT_REST" type="button" :class="press" @click="room = DRAFTS_AT_REST">{{ t(`ui.action.showFewer`) }}</button>
    </Fold>
</template>
