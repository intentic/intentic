<!-- Why a filtered row matched, under its title: on a board card and the children in its tray, and on what the query found
     off the board (BeyondResults). An identifier or a model's name is its own evidence, since nothing else on the row says
     it, spelled as typed and named whole when it is. Any other hit is the line it was found in, its speaker named (MatchLine),
     and how many more messages say the words, which tells a conversation about them from one that names them once. A hit in
     the title draws nothing: the title is on the row, marked there. -->
<script setup lang="ts">
import type { MatchSnippet } from "@intentic/sandbox-contract/schemas/agent-search";
import { StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import MatchLine from "./MatchLine.vue";
import type { IdMatch } from "../../features/agents/board/idMatch";
import { markSegments } from "../../lib/markSegments";

const props = defineProps<{
    idMatch?: IdMatch | undefined;
    snippet?: (MatchSnippet & { readonly draft?: true }) | undefined;
    needle: string;
    matchCase: boolean;
    // How much of the line a row has the height for: two under a card, one in a list of rows.
    lines: 1 | 2;
}>();

const t = useT();
// Ids have no case, so neither does the mark.
const idRuns = computed(() => (props.idMatch === undefined ? [] : markSegments(props.idMatch.text, props.idMatch.mark)));
const more = computed(() => (props.snippet?.messages ?? 1) - 1);
</script>

<template>
    <span v-if="idMatch !== undefined" class="flex min-w-0 items-center gap-2 text-2xs leading-4 text-muted" data-match>
        <span class="min-w-0 truncate" :class="idMatch.words === true ? '' : 'font-mono'">
            <span v-for="(run, at) in idRuns" :key="at" :class="run.hit ? 'rounded-sm bg-primary-600/30 text-content' : ''">{{ run.text }}</span>
        </span>
        <!-- In the mark's ink: the whole id is the hit. -->
        <StatusBadge v-if="idMatch.exact" variant="primary" size="xs" :label="t(`agents.agentCard.exactId`)" class="shrink-0" />
    </span>
    <!-- The count stands at the row's right edge, off the quote's last line, so down a lane the counts read as one column. -->
    <span v-else-if="snippet !== undefined" class="flex min-w-0 items-end gap-3 text-2xs leading-4 text-muted" data-match>
        <MatchLine :snippet="snippet" :needle="needle" :match-case="matchCase" class="min-w-0 flex-1" :class="lines === 1 ? 'block truncate' : 'line-clamp-2'" />
        <span v-if="more > 0" class="shrink-0 tabular-nums text-subtle">{{ t(`common.matchLine.more`, { count: more }, more) }}</span>
    </span>
</template>
