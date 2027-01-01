<!-- One finding of the board's card (OwedCard.vue), in two lines and named as a session beside it is (features/inbox/findingWords.ts):
     its source's glyph in its severity's ink, its title, which opens the source's own board on it, and how old it is; then
     where it is and what is next, with the press that puts an agent on it or takes it away. -->
<script setup lang="ts">
import { AgentRunButton, Button, Icon, Notice } from "@intentic/ui";
import { formatAge } from "@intentic/ui/format";
import { computed } from "vue";
import MarkedText from "../../../../components/match/MarkedText.vue";
import SessionTitle from "../../../../parts/fleet/SessionTitle.vue";
import FindingLine from "../../../inbox/FindingLine.vue";
import { findingWords } from "../../../inbox/findingWords";
import { FACET_ICONS } from "../../../inbox/inboxFacets";
import type { InboxRow } from "../../../inbox/inboxSources";
import { useFindingPresses } from "../../../inbox/useFindingPresses";

const { row, now, query = ``, matchCase = false } = defineProps<{ row: InboxRow; now: number; query?: string; matchCase?: boolean }>();

const finding = computed(() => row.finding);
const words = computed(() => findingWords(finding.value, query !== ``));

const INKS = { danger: `text-danger`, warning: `text-warning`, info: `text-subtle` } as const;

const { picker, pressing, finishing, failure, fixable, fix, done, finish } = useFindingPresses(() => row);
</script>

<template>
    <li class="flex min-w-0 flex-col gap-1.5" data-board-owed-row>
        <div class="flex min-w-0 items-start gap-2.5">
            <span class="flex h-4 w-4.5 shrink-0 items-center justify-center"><Icon :name="FACET_ICONS[finding.facet]" class="text-xs" :class="INKS[finding.severity]" /></span>
            <div class="flex min-w-0 flex-1 flex-col text-2xs text-muted">
                <div class="flex min-w-0 items-baseline gap-2">
                    <!-- The whole title on a hover: always where its short form stands for it, else only where it is cut. -->
                    <button
                        type="button"
                        v-tooltip.top="words.short === undefined ? undefined : words.title"
                        class="min-w-0 flex-1 rounded-sm text-left text-xs leading-4 font-semibold text-content underline-offset-2 hover:underline"
                        @click="row.source.open(finding.id)"
                    >
                        <span v-tooltip.top.overflow="words.short === undefined ? words.title : undefined" class="block" :class="query === `` ? `truncate` : `break-words`">
                            <SessionTitle :title="words.title" :words="words.short"><MarkedText :text="finding.title" :needle="query" :match-case="matchCase" /></SessionTitle>
                        </span>
                    </button>
                    <span v-if="finding.since !== undefined" class="shrink-0 tabular-nums">{{ formatAge(finding.since, now) }}</span>
                </div>
                <FindingLine :words="words" :query="query" :match-case="matchCase">
                    <!-- Taller than the line it ends, which would set its row further apart than one with nothing to press. -->
                    <div v-if="done || fixable" class="-my-1 ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-x-1 pointer-coarse:-my-1.5">
                        <Button v-if="done" :label="done.label" tier="quiet" size="small" thumb :loading="finishing" :disabled="pressing" @click="finish" />
                        <AgentRunButton v-if="fixable && fixable.role !== undefined" :label="fixable.label" :picker="picker" tier="quiet" size="small" compact thumb :loading="pressing && !finishing" :disabled="pressing" @run="fix" />
                        <Button v-else-if="fixable" :label="fixable.label" tier="quiet" size="small" thumb :loading="pressing && !finishing" :disabled="pressing" @click="fix" />
                    </div>
                </FindingLine>
            </div>
        </div>
        <Notice v-if="failure" :of="failure" size="sm" />
    </li>
</template>
