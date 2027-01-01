<!-- One finding, the same way whichever source found it: its source's glyph in its severity's ink, its title as its author
     wrote it, one line of where, its handle, the reader's move and since when, then the agent on it and the press that puts
     one on it, or that takes the finding away. Under it, for one still here after an agent was on it, what that agent came
     to: the step it left, whole, since the press beside it has an agent take that step, and why. The row opens the source's own view on it, where its detail and every other
     press live. -->
<script setup lang="ts">
import type { InboxFinding } from "@intentic/extension-api";
import { AgentRunButton, Button, Icon, Row, fixStanceLook } from "@intentic/ui";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../lib/routes/links";
import { FACET_ICONS } from "./inboxFacets";
import { findingAbout, type InboxRow } from "./inboxSources";
import { useFindingPresses } from "./useFindingPresses";

const { row, now, bright = false } = defineProps<{
    row: InboxRow;
    now: number;
    // The page's one bright press (InboxView.vue): the topmost loud one.
    bright?: boolean;
}>();

const finding = computed<InboxFinding>(() => row.finding);

const tone = computed(() => (finding.value.severity === `info` ? `default` : finding.value.severity));

const description = computed(() => findingAbout(finding.value, now));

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
        :title="finding.title"
        :description="description"
        interactive
        indent
        header-button
        chevron
        controls="under"
        @header-click="open"
        @click="open"
    >
        <template v-if="chip || done || fixable" #control>
            <!-- More presses than the row has room for break among themselves: the row's chevron was left alone on a line of its own. -->
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2 md:justify-end">
                <RouterLink
                    v-if="chip"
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
        <!-- Text, never markup: an agent wrote it after reading what others did. -->
        <template v-if="finding.outcome" #below>
            <div class="flex max-w-prose flex-col gap-1 text-sm break-words">
                <p v-if="finding.outcome.step" class="text-content">{{ finding.outcome.step }}</p>
                <p v-if="finding.outcome.why" v-tooltip.overflow="finding.outcome.why" class="line-clamp-2 text-muted">{{ finding.outcome.why }}</p>
            </div>
        </template>
    </Row>
</template>
