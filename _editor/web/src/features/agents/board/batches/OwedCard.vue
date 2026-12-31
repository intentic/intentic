<!-- The problems found in the work that wait on the reader (features/inbox/owedFindings.ts), all of them on one card in
     Attention, the worst first: a few at rest, the rest a press away, and every match under a search. It is named for the
     Inbox, which its name opens and which lists the rest of what was found: the Agents tile counts the card as one, and with
     "3 findings" for its name nobody read it as the 1 on the tile (2026-12-31). How many is its lit tag. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { DRAFTS_AT_REST, DRAFTS_STEP } from "../../../../models/fleet/batches/upcoming";
import { navigation } from "../../../../workbench/navigation/navigation";
import { INBOX_VIEW_ID } from "../../../../workbench/views/registry";
import type { InboxRow } from "../../../inbox/inboxSources";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import OwedRow from "./OwedRow.vue";

const { rows, fit = `full`, now, query = ``, matchCase = false } = defineProps<{ rows: readonly InboxRow[]; fit?: CardFit; now: number; query?: string; matchCase?: boolean }>();

const t = useT();
const whole = computed(() => fit === `full` || fit === `compact`);
const room = ref(DRAFTS_AT_REST);
const shown = computed(() => (query === `` ? rows.slice(0, room.value) : rows));
const more = computed(() => rows.length - shown.value.length);
const found = computed(() => t(`agents.batches.findingsCount`, { count: rows.length }, rows.length));

const toInbox = (): void => void navigation().push(here(page.extension(INBOX_VIEW_ID)));
</script>

<template>
    <div class="session-card session-card-attention flex w-full cursor-default flex-col rounded-2xl border text-left" :class="whole ? `gap-2 px-4 py-3.5` : `p-2`" data-fit-unit data-board-owed-card role="group" :aria-label="`${t(`inbox.title`)} · ${found}`">
        <BatchHead icon="inbox" :title="t(`inbox.title`)" :words="found" asks :fit="fit" links @press="toInbox" />
        <template v-if="whole">
            <ul class="flex flex-col gap-2.5 pointer-coarse:gap-0">
                <OwedRow v-for="row in shown" :key="row.key" :row="row" :now="now" :query="query" :match-case="matchCase" />
            </ul>
            <button v-if="more > 0" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `ml-7 self-start`)" @click="room += DRAFTS_STEP">
                {{ t(`agents.batches.more`, { count: more }) }}
            </button>
            <button v-else-if="query === `` && rows.length > DRAFTS_AT_REST" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `ml-7 self-start`)" @click="room = DRAFTS_AT_REST">
                {{ t(`ui.action.showFewer`) }}
            </button>
        </template>
    </div>
</template>
