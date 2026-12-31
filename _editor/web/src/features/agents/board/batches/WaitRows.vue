<!-- The findings that can wait (features/inbox/inboxSources.ts `canWait`), as the rows of their panel under Attention
     (view/laneGroups.ts `wait`), whose head names and folds them. Nothing here is lit or counted. On a board too narrow for
     rows, how many there are, which opens the Inbox. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { here, page } from "../../../../lib/routes/links";
import { navigation } from "../../../../workbench/navigation/navigation";
import { INBOX_VIEW_ID } from "../../../../workbench/views/registry";
import type { InboxRow } from "../../../inbox/inboxSources";
import type { CardFit } from "../view/boardGrid";
import BatchHead from "./BatchHead.vue";
import OwedRows from "./OwedRows.vue";

const { rows, fit = `full`, now } = defineProps<{ rows: readonly InboxRow[]; fit?: CardFit; now: number }>();

const t = useT();
const whole = computed(() => fit === `full` || fit === `compact`);
</script>

<template>
    <OwedRows v-if="whole" class="px-3 pb-2 pt-1" :rows="rows" :now="now" data-fit-unit data-board-wait />
    <BatchHead
        v-else
        icon="inbox"
        :title="t(`inbox.title`)"
        :words="t(`agents.batches.findingsCount`, { count: rows.length }, rows.length)"
        :fit="fit"
        links
        data-fit-unit
        data-board-wait
        @press="void navigation().push(here(page.extension(INBOX_VIEW_ID)))"
    />
</template>
