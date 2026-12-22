<!-- THE INBOX (2026-12-19): the problems found in the work, from every source that finds them, in one list. What the owner's
     users hit, the forges' issues and pull requests, CI, PostHog, other sandboxes' reports: each source's rows read the
     same way (InboxRow.vue), grouped by whose move it is, the reader's first. This is the area's first place, Everything;
     each source's own board is a place beside it in the column the area docks by the rail (inboxArea.ts), and a row opens
     its board on it. A decision waiting on a person's yes is an ask, not a finding, and is not drawn here. -->
<script setup lang="ts">
import type { InboxMove } from "@intentic/extension-api";
import { EmptyState, Notice, RowGroup, SplitView, useNow } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useOperations } from "../../workbench/operations/operations";
import InboxRow from "./InboxRow.vue";
import { INBOX_FIXES, inboxRowsOf, inboxSources } from "./inboxSources";

const t = useT();
const now = useNow(true, 60_000);

const rows = computed(() => inboxRowsOf(inboxSources()));

// One bright press on the page, the topmost trouble nobody is on: each source's board drew its own loud rows, and side by
// side they would light half the list. The rest of the loud presses are quiet, as every other one is.
const bright = computed(() => rows.value.find((row) => row.finding.fix?.loud === true)?.key);

const MOVES: readonly InboxMove[] = [`you`, `agent`, `others`];
const sections = computed(() => MOVES.map((move) => ({ move, rows: rows.value.filter((row) => row.finding.move === move) })).filter((section) => section.rows.length > 0));

// The newest press that did not start an agent, whichever row it was on: the rows' runs are the ledger's (InboxRow.vue).
const fixes = useOperations(INBOX_FIXES);
const newest = computed(() => fixes.all.value.at(-1));
const notice = computed(() => newest.value?.failure);
</script>

<template>
    <!-- No index of its own: the column beside the rail is the area's (Everything and each source's board), docked by the
         host around this page and every board alike. -->
    <SplitView :title="t(`inbox.all`)" scroll="page">
        <template v-if="notice !== undefined" #strips>
            <Notice :of="notice" size="sm" :dismiss-label="t(`ui.action.dismiss`)" @dismiss="fixes.dismiss(newest?.tag)" />
        </template>

        <template #detail>
            <EmptyState v-if="rows.length === 0" icon="inbox" :title="t(`inbox.empty`)" :line="t(`inbox.emptyLine`)" />
            <div v-else class="flex flex-col gap-4">
                <RowGroup v-for="section in sections" :key="section.move" :label="t(`inbox.move.${section.move}`)">
                    <InboxRow v-for="row in section.rows" :key="row.key" :row="row" :now="now" :bright="row.key === bright" />
                </RowGroup>
            </div>
        </template>
    </SplitView>
</template>
