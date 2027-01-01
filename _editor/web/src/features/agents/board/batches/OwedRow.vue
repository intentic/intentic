<!-- One finding of the board's card (OwedCard.vue): its source's glyph in its severity's ink, its title, which opens the
     source's own board on it, one line of where and what is owed, and the press that puts an agent on it or takes it away.
     A step an agent left is under it, whole on a press, since the press beside it has an agent take that step. -->
<script setup lang="ts">
import { AgentRunButton, Button, Fold, Icon, Notice } from "@intentic/ui";
import { computed } from "vue";
import MarkedText from "../../../../components/match/MarkedText.vue";
import { FACET_ICONS } from "../../../inbox/inboxFacets";
import { findingAbout, type InboxRow } from "../../../inbox/inboxSources";
import { useFindingPresses } from "../../../inbox/useFindingPresses";

const { row, now, query = ``, matchCase = false } = defineProps<{ row: InboxRow; now: number; query?: string; matchCase?: boolean }>();

const finding = computed(() => row.finding);
const about = computed(() => findingAbout(finding.value, now, finding.value.agent?.label));
const step = computed(() => finding.value.outcome?.step);

const INKS = { danger: `text-danger`, warning: `text-warning`, info: `text-subtle` } as const;

const { picker, pressing, finishing, failure, fixable, fix, done, finish } = useFindingPresses(() => row);
</script>

<template>
    <li class="flex min-w-0 flex-col gap-1.5 pointer-coarse:pt-2" data-board-owed-row>
        <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <div class="flex min-w-40 flex-1 items-start gap-2.5">
                <span class="flex h-4 w-4.5 shrink-0 items-center justify-center"><Icon :name="FACET_ICONS[finding.facet]" class="text-xs" :class="INKS[finding.severity]" /></span>
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                    <button type="button" class="line-clamp-2 break-words text-left text-xs text-content underline-offset-2 hover:underline" @click="row.source.open(finding.id)">
                        <MarkedText :text="finding.title" :needle="query" :match-case="matchCase" />
                    </button>
                    <span v-tooltip.top.overflow="about" class="truncate text-2xs text-muted"><MarkedText :text="about" :needle="query" :match-case="matchCase" /></span>
                    <Fold v-if="step" v-slot="{ open, press }">
                        <button v-bind="press" class="break-words text-left text-2xs leading-4 text-content" :class="open ? `` : `line-clamp-3`">{{ step }}</button>
                    </Fold>
                </div>
            </div>
            <!-- A thumb's press is taller than its words: under the row's line it takes that height out of the line's own. -->
            <div v-if="done || fixable" class="ml-auto flex shrink-0 items-center gap-1 pointer-coarse:-mt-3">
                <Button v-if="done" :label="done.label" tier="quiet" size="small" thumb :loading="finishing" :disabled="pressing" @click="finish" />
                <AgentRunButton v-if="fixable && fixable.role !== undefined" :label="fixable.label" :picker="picker" tier="quiet" size="small" compact thumb :loading="pressing && !finishing" :disabled="pressing" @run="fix" />
                <Button v-else-if="fixable" :label="fixable.label" tier="quiet" size="small" thumb :loading="pressing && !finishing" :disabled="pressing" @click="fix" />
            </div>
        </div>
        <Notice v-if="failure" :of="failure" size="sm" />
    </li>
</template>
