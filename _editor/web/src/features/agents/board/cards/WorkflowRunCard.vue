<script setup lang="ts">
import { formatAge, formatMoney, Icon, StatusBadge, toneWash, ui, useDevice } from "@intentic/ui";
import { indexOfTerm, type MatchSnippet, quoteOf } from "@intentic/sandbox-contract/schemas/agent-search";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { computed } from "vue";
import { laneOfRun, runningTitles, spentOn } from "../../../../models/fleet/useWorkflowRuns";
import { liveSessions } from "../../../../models/conversations/run/chatRun";
import { useT } from "@intentic/ui/i18n";
import MatchEvidence from "../../../../components/match/MatchEvidence.vue";
import { markSegments } from "../../../../lib/markSegments";
import { vSelectionBlade } from "../../../../models/fleet/board/selectionBlade";
import { runCardKey } from "../../../../models/sandbox/liveMetrics";
import SessionMetrics from "../../metrics/SessionMetrics.vue";
import type { CardFit } from "../view/boardGrid";

// A workflow run's row on the board, an agent card's sibling, not one: same shell (radius, border, lane bar, hover)
// since it shares the column, but no provider/branch/worktree/transcript, so Land/Archive/diff don't apply.
// Shows only what a run has: progress through the graph, what's burning right now, and Stop.
// Clicking opens its live sessions side by side, one pane per attempt; that's why it lives on this board and not only
// the workflows page. What a press does when the chat already shows them is the board's (boardPresses.openRun).

// `dense` is the stacked, narrow board, exactly as AgentCard means it: it does not change what this row says, only
// that it is drawn at the ledger's weight, since a stacked board's lanes are told apart by their order.
const t = useT();

// `fit`: how much of the card the board's width leaves room for (boardGrid.ts `CardFit`), as for an agent card.
const { run, dense, selected, fit = `full`, query = ``, matchCase = false, step, stepMatch } = defineProps<{
    run: WorkflowRun;
    dense?: boolean;
    selected?: boolean;
    needsYou?: boolean;
    stopping?: boolean;
    fit?: CardFit;
    // The board's filter while there is one: the run then draws the search face an agent card does (AgentCard), its name and
    // its request marked, or the step the words were found in, and not what it is made of.
    query?: string;
    matchCase?: boolean;
    // The step whose conversation the words were found in, by its title, and the line they were found on.
    step?: string;
    stepMatch?: MatchSnippet;
}>();
const emit = defineEmits<{ open: []; stop: []; graph: []; archive: []; restore: [] }>();

const lane = computed(() => laneOfRun(run));
const live = computed(() => liveSessions(run));
const doing = computed(() => runningTitles(run));
const spent = computed(() => spentOn(run));
const done = computed(() => run.steps.filter(({ state }) => state === `done`).length);

const found = computed(() => query !== ``);
const marks = (text: string) => markSegments(text, query, matchCase);
const HIT = `rounded-sm bg-primary-600/30 text-content`;
// Under a query, the request where the words were found, or nothing of it where they are elsewhere.
const request = computed(() => {
    const words = run.request;
    if (words === undefined || !found.value) {
        return words;
    }
    return indexOfTerm(matchCase ? words : words.toLowerCase(), query) === -1 ? undefined : quoteOf(words.replace(/\s+/gu, ` `).trim(), query, matchCase);
});

// State word in the board's own vocabulary.
// Only `running` gets its own color here; the other "look at this" states already have the lane bar.
// The board's lane weight, read the same way AgentCard reads it (`live` there): a run in Attention or Active is
// drawn at the live size, one in Finished at the ledger's. Named for the lane rather than for liveness because
// `live` is already this file's word for the run's running sessions.
// It has to agree with the agent cards or a lane draws two card sizes in one column, which reads as a bug rather
// than as a hierarchy.
const bigLane = computed(() => dense !== true && lane.value !== `finished`);
// A slim card's name takes its first line whole and its presses wrap under it; a tile card is its glyph alone.
const slim = computed(() => fit !== `full`);
const pad = computed(() => {
    if (fit === `tile`) {
        return `items-center px-1 py-2`;
    }
    if (slim.value) {
        return `gap-2 p-3`;
    }
    return bigLane.value ? `gap-2.5 p-3.5` : `gap-2 p-3.5`;
});

// The row's presses that wait for a hover, drawn at rest where there is no hover (a touch screen); the diagram's also on
// the row the chat is showing, where pressing the row again only points at the chat: one reader pressed a selected row
// twenty times before finding the diagram's press under the pointer.
const { coarse } = useDevice();
const HOVER_REVEAL = `opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100`;
const hoverAction = computed(() => (coarse.value ? `` : HOVER_REVEAL));
const graphAction = computed(() => (coarse.value || selected ? `` : HOVER_REVEAL));

const TONE: Record<WorkflowRun["state"], string> = {
    running: `text-link`,
    done: `text-success`,
    failed: `text-danger`,
    stopped: `text-faint`,
    overspent: `text-warning`,
    error: `text-danger`,
};
</script>

<template>
    <div
        role="group"
        :aria-label="run.workflow.name"
        class="session-card group flex w-full select-none flex-col rounded-2xl border border-dashed text-left outline-none [--card-border:var(--color-line-strong)]"
        :class="[
            // Same step the agent cards take (AgentCard's `live`), so a lane draws one card size.
            pad,
            /* Dashed, and that is the whole visual claim: this is a container of the solid cards around it rather than one of them.
               The dashes take their ink from `--card-border` above, since `.session-card` rests every card's border at transparent:
               left there, the run read as one more agent card. */
            lane === 'attention' ? 'session-card-attention' : '',
            // The agent card's selection, on the agent card's channel: the chat panel is showing THIS run, and
            // a board that says so about a session but not about a run makes the run look like a thing you
            // cannot point the chat at.
            selected ? 'session-card-on' : '',
            // Dimmed while the stop runs, and no more: its presses are pressed out one by one below, and the click
            // that opens the run's sessions is not one of them.
            stopping ? 'opacity-60' : '',
        ]"
        v-selection-blade="selected"
        @click="emit(`open`)"
    >
        <!-- A tile card: the glyph, a dot while a step waits on the reader, the name in the hover. -->
        <button
            v-if="fit === `tile`"
            type="button"
            class="relative rounded-full"
            v-tooltip.right="run.workflow.name"
            :aria-label="t(`agents.workflowRunCard.openSessions`, { name: run.workflow.name })"
            @click.stop="emit(`open`)"
        >
            <span class="flex h-7 w-7 items-center justify-center rounded-full ring-(length:--ring-track) ring-inset ring-content/12">
                <Icon name="sitemap" class="text-xs text-link" />
            </span>
            <span v-if="needsYou" class="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-full" :class="toneWash(`warning`)">
                <span class="block size-1.5 rounded-full bg-current" />
            </span>
        </button>
        <div v-else class="flex items-center gap-2.5" :class="slim ? 'flex-wrap gap-y-2' : ''">
            <!-- Graph glyph where an agent card has its identity tile: one look says this row is a shape, not a session. -->
            <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-(length:--ring-track) ring-inset ring-content/12">
                <span class="flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-full bg-primary-600/15">
                    <Icon name="sitemap" class="text-2xs text-link" />
                </span>
            </span>
            <!-- `break-words` for the reason AgentCard's title states: a clamp only ellipsises a VERTICAL overrun. -->
            <button
                type="button"
                :aria-label="t(`agents.workflowRunCard.openSessions`, { name: run.workflow.name })"
                class="min-w-0 flex-1 rounded-sm text-left font-semibold text-content"
                :class="slim ? 'line-clamp-3 basis-[calc(100%-2.375rem)] break-words text-xs leading-snug' : bigLane ? 'line-clamp-2 break-words text-xs leading-snug' : 'truncate text-xs'"
                @click.stop="emit(`open`)"
            >
                <span v-for="(part, at) in marks(run.workflow.name)" :key="at" :class="part.hit ? HIT : ''">{{ part.text }}</span>
            </button>
            <!-- Waiting runs use the agent card's attention chip. -->
            <StatusBadge
                v-if="needsYou"
                v-tooltip.top="{ title: t(`agents.workflowRunCard.stepWaiting`), note: t(`agents.workflowRunCard.openToAnswer`) }"
                variant="warning"
                loud
                size="xs"
                :label="t(`agents.workflowRunCard.needs`)"
                class="shrink-0"
            />
            <button
                type="button"
                :aria-label="t(`agents.workflowRunCard.openRunsGraph`)"
                v-tooltip.top="t(`agents.workflowRunCard.openGraph`)"
                class="shrink-0 rounded p-1 text-subtle hover:text-content"
                :class="[graphAction, slim ? 'ml-auto' : '']"
                @click.stop="emit(`graph`)"
            >
                <Icon name="external-link" class="text-2xs" />
            </button>
            <!-- Ended runs use the action slot for archive. -->
            <button
                v-if="run.state !== `running` && run.archivedAt === undefined"
                type="button"
                :aria-label="t(`agents.workflowRunCard.archiveRun`)"
                v-tooltip.top="{ title: t(`agents.workflowRunCard.archive`), note: t(`agents.words.allKept`) }"
                :disabled="stopping"
                class="shrink-0 rounded p-1 text-subtle hover:bg-content/10 hover:text-content"
                :class="hoverAction"
                @click.stop="emit(`archive`)"
            >
                <Icon name="box" class="text-2xs" />
            </button>
            <!-- The way back, permanent and per-row, like the archived agent card's: an undo on the card can't expire. -->
            <button
                v-if="run.archivedAt !== undefined"
                type="button"
                :aria-label="t(`agents.workflowRunCard.restoreRun`)"
                v-tooltip.top="t(`agents.workflowRunCard.restore`)"
                :disabled="stopping"
                class="shrink-0 rounded p-1 text-subtle hover:bg-content/10 hover:text-content"
                :class="hoverAction"
                @click.stop="emit(`restore`)"
            >
                <Icon name="undo" class="text-2xs" />
            </button>
            <!-- Active runs keep their primary open action visible. -->
            <button
                v-if="run.state === `running`"
                type="button"
                :aria-label="t(`agents.workflowRunCard.stopWorkflowRun`)"
                v-tooltip.top="{
                    title: t(`agents.workflowRunCard.stop`),
                    rows: [{ label: t(`agents.workflowRunCard.liveSessions`), value: live.length }],
                    note: t(`agents.workflowRunCard.stepsCutOff`),
                }"
                :disabled="stopping"
                :class="ui.iconButton({ size: `xs`, tone: `danger` }, `shrink-0`)"
                @click.stop="emit(`stop`)"
            >
                <Icon :name="stopping ? `spinner` : `stop`" :spin="stopping" class="text-2xs" />
            </button>
            <Icon v-else :name="run.state === `done` ? `check-circle` : `sitemap`" class="shrink-0 text-base" :class="TONE[run.state]" />
        </div>

        <!-- What it was asked to do; absent for a run started on the workflows page, with no composer to read one from. -->
        <p v-if="request && !slim" class="line-clamp-2 text-2xs leading-4 text-muted" :class="found ? '' : 'italic'">
            <span v-for="(part, at) in marks(request)" :key="at" :class="part.hit ? HIT : ''">{{ part.text }}</span>
        </p>
        <div v-if="found && step !== undefined && !slim" class="flex min-w-0 flex-col">
            <span class="truncate text-2xs leading-4 text-muted">
                <span v-for="(part, at) in marks(step)" :key="at" :class="part.hit ? HIT : ''">{{ part.text }}</span>
            </span>
            <MatchEvidence :snippet="stepMatch" :needle="query" :match-case="matchCase" :lines="2" />
        </div>

        <div v-if="!found && (fit === `full` || fit === `compact`)" class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-2xs text-muted">
            <span :class="TONE[run.state]">{{ run.state === `running` ? t(`agents.workflowRunCard.live`, { count: live.length }) : run.state }}</span>
            <span>{{ t(`agents.workflowRunCard.steps`, { done, count: run.steps.length }) }}</span>
            <template v-if="!slim">
                <span v-if="spent > 0">{{ formatMoney(spent) }}</span>
                <!-- Opt-in geek metrics, as an agent card draws them: what every step's processes hold now, together. -->
                <SessionMetrics :card="runCardKey(run.runId)" />
            </template>
            <!-- Archived rows date by filing, not start, like the agent card: "when" means "when I put it away". -->
            <span v-if="run.archivedAt !== undefined">{{ t(`agents.workflowRunCard.archived`, { archivedAt: formatAge(run.archivedAt) }) }}</span>
            <span v-else>{{ formatAge(run.startedAt) }}</span>
        </div>

        <!-- Usage reports the active work, not only the completed step count. -->
        <p v-if="!found && doing.length > 0 && (fit === `full` || fit === `compact`)" class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
            <Icon name="spinner" spin class="shrink-0 text-2xs text-link" />
            <span class="truncate">{{ doing.join(` · `) }}</span>
        </p>
        <p v-else-if="!found && run.detail && fit === `full`" class="line-clamp-2 text-2xs leading-4" :class="lane === `attention` ? `text-warning` : `text-subtle`">
            {{ run.detail }}
        </p>
    </div>
</template>
