<!-- The problems found in the work that need the reader (features/inbox/owedFindings.ts), all of them on one card in
     Attention. It is named for the Inbox, which its name opens and which lists the rest of what was found: the Agents tile
     counts the card as one, and with "3 findings" for its name nobody read it as the 1 on the tile (2026-12-31). How many is
     its lit tag. Those that can wait are not on it (view/laneGroups.ts `wait`), but under a search it holds every match, and
     is lit only where one of them needs the reader. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { navigation } from "../../../../workbench/navigation/navigation";
import { INBOX_VIEW_ID } from "../../../../workbench/views/registry";
import { canWait, type InboxRow } from "../../../inbox/inboxSources";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import OwedRows from "./OwedRows.vue";

const { rows, fit = `full`, now, query = ``, matchCase = false } = defineProps<{ rows: readonly InboxRow[]; fit?: CardFit; now: number; query?: string; matchCase?: boolean }>();

const t = useT();
const whole = computed(() => fit === `full` || fit === `compact`);
const asks = computed(() => rows.some((row) => !canWait(row)));
const found = computed(() => t(`agents.batches.findingsCount`, { count: rows.length }, rows.length));

const toInbox = (): void => void navigation().push(here(page.extension(INBOX_VIEW_ID)));
</script>

<template>
    <div
        class="session-card flex w-full cursor-default flex-col rounded-2xl border text-left"
        :class="[asks ? `session-card-attention` : ``, whole ? `gap-2 px-4 py-3.5` : `p-2`]"
        data-fit-unit
        data-board-owed-card
        role="group"
        :aria-label="`${t(`inbox.title`)} · ${found}`"
    >
        <BatchHead icon="inbox" :title="t(`inbox.title`)" :words="found" :asks="asks" :fit="fit" links @press="toInbox" />
        <OwedRows v-if="whole" :rows="rows" :now="now" :query="query" :match-case="matchCase" />
    </div>
</template>
