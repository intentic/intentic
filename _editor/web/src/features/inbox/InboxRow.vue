<!-- One finding, the same way whichever source found it: its source's glyph in its severity's ink, its title, named as a session
     is where its source gave it a short form (findingWords.ts), one line of where, its handle, the reader's move and since
     when, then the agent on it and the press that puts one on it, or that takes the finding away. Under it, for one still
     here after an agent was on it, a line of what that agent left, after how it stands: whole on a press, with why. The row
     opens the source's own view on it, where its detail and every other press live. -->
<script setup lang="ts">
import type { InboxFinding } from "@intentic/extension-api";
import { AgentRunButton, Button, Icon, Row, fixStanceLook, timeAgo } from "@intentic/ui";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../lib/routes/links";
import SessionTitle from "../../parts/fleet/SessionTitle.vue";
import FindingLine from "./FindingLine.vue";
import { findingWords } from "./findingWords";
import { FACET_ICONS } from "./inboxFacets";
import type { InboxRow } from "./inboxSources";
import { useFindingPresses } from "./useFindingPresses";

const { row, now, bright = false } = defineProps<{
    row: InboxRow;
    now: number;
    // The page's one bright press (InboxView.vue): the topmost loud one.
    bright?: boolean;
}>();

const finding = computed<InboxFinding>(() => row.finding);

const tone = computed(() => (finding.value.severity === `info` ? `default` : finding.value.severity));

const words = computed(() => findingWords(finding.value));
const description = computed(() => {
    const { place, owes } = words.value;
    const since = finding.value.since;
    return [place, owes, since === undefined ? undefined : timeAgo(since, { now, days: true })].filter((part) => part !== undefined && part !== ``).join(` · `);
});

const chip = computed(() => {
    const agent = finding.value.agent;
    return agent === undefined ? undefined : { ...fixStanceLook(agent.stance), to: here(page.agent(agent.conversationId)), label: agent.label, hint: agent.hint };
});

const { picker, pressing, finishing, fixable, fix, done, finish } = useFindingPresses(() => row);

const open = (): void => row.source.open(finding.value.id);
</script>

<template>
    <Row
        :icon="FACET_ICONS[finding.facet]"
        :tone="tone"
        :description="description"
        interactive
        indent
        header-button
        chevron
        controls="under"
        @header-click="open"
        @click="open"
    >
        <template #title>
            <span v-tooltip.overflow="words.title" class="block truncate pointer-coarse:line-clamp-4 pointer-coarse:whitespace-normal">
                <SessionTitle :title="words.title" :words="words.short">{{ finding.title }}</SessionTitle>
            </span>
        </template>
        <template v-if="(chip && !words.left) || done || fixable" #control>
            <!-- More presses than the row has room for break among themselves: the row's chevron was left alone on a line of its own. -->
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2 md:justify-end">
                <RouterLink
                    v-if="chip && !words.left"
                    v-tooltip.bottom="chip.hint || undefined"
                    :to="chip.to"
                    class="ui-chip shrink-0 font-medium"
                    :class="[chip.ink, chip.chip]"
                >
                    <span class="flex items-baseline gap-1"><Icon :name="chip.icon" :spin="chip.spin" class="text-2xs" />{{ chip.label }}</span>
                </RouterLink>
                <Button v-if="done" :label="done.label" tier="quiet" size="small" :loading="finishing" :disabled="pressing" @click="finish" />
                <template v-if="fixable">
                    <AgentRunButton
                        v-if="fixable.role !== undefined"
                        :label="fixable.label"
                        :picker="picker"
                        :tier="bright ? `accent` : `quiet`"
                        size="small"
                        :loading="pressing && !finishing"
                        :disabled="pressing"
                        @run="fix"
                    />
                    <Button v-else :label="fixable.label" :tier="bright ? `accent` : `quiet`" size="small" :loading="pressing && !finishing" :disabled="pressing" @click="fix" />
                </template>
            </div>
        </template>
        <!-- Its own press, not the row's. -->
        <template v-if="words.left" #below>
            <FindingLine :words="words" class="max-w-prose text-xs text-muted" @click.stop>
                <template #lead>
                    <RouterLink v-if="chip" v-tooltip.bottom="chip.hint || undefined" :to="chip.to" class="ui-chip shrink-0 font-medium" :class="[chip.ink, chip.chip]">
                        <span class="flex items-baseline gap-1"><Icon :name="chip.icon" :spin="chip.spin" class="text-2xs" />{{ chip.label }}</span>
                    </RouterLink>
                </template>
            </FindingLine>
        </template>
    </Row>
</template>
