<script setup lang="ts">
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { Meter, SectionHeader, type Tip, ui } from "@intentic/ui";
import { formatBinaryBytes, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { agentDisplayTitle } from "../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../models/fleet/useAgents";
import { openById } from "../../../models/fleet/useAgents-actions";
import { CARD_METRICS_KEY, HEAVY_SESSION_SHARE } from "../../../models/sandbox/liveMetrics";
import { useSandboxReadout } from "./sandboxFigures";

// The popover the board's metrics open: every figure the header's meters leave out, grouped by
// what it answers. The gauges again with their capacity, then the machine's other readings, then which kinds of process
// hold the memory, one kind a row with the small ones folded (sandboxFigures.ts decides which), since a row of
// side-by-side kinds reads as a puzzle rather than a list. Last, which cards hold it, heaviest first, each with all its
// subagents as the card itself counts them (CARD_METRICS_KEY), every process once: where the memory went, in one look
// rather than a scan across every card, and each row opens its conversation, so the one eating the box is a press from
// being stopped. Under them, what no card counts and every process, which the rows above add up to. Every figure explains itself on hover, since "load" or "pressure" is a number
// only a reader who already knows it can read bare; a figure past its limit wears the warning dot there too. Its heading
// is the board readout's header (BoardMetrics.vue).

const t = useT();

const props = defineProps<{
    metrics: SandboxMetrics;
}>();

const cards = inject(CARD_METRICS_KEY, undefined);
const readout = useSandboxReadout(
    () => props.metrics,
    () => cards?.value,
);
const warned = (hint: Tip, warn: boolean): Tip => (warn ? { ...hint, tone: `warning` } : hint);

// The two lists' headings, each read on hover as what its bars measure.
const rolesTip = computed((): Tip => ({ title: t(`agents.liveMetrics.rolesLabel`), note: t(`agents.liveMetrics.rolesNote`) }));
const sessionsTip = computed((): Tip => ({
    title: t(`agents.liveMetrics.sessionsLabel`),
    rows: [
        { label: t(`agents.liveMetrics.cpuLabel`), value: t(`agents.liveMetrics.cpuPerCore`) },
        { label: t(`agents.liveMetrics.tinted`), value: t(`agents.liveMetrics.tintAt`, { percent: formatPercent(HEAVY_SESSION_SHARE * 100) }) },
    ],
    note: `${t(`agents.liveMetrics.sessionsNote`)} ${t(`agents.liveMetrics.pressToOpen`)}`,
}));

// Folded until asked for, and for as long as the panel stays open.
const smallOpen = ref(false);
const shownRoles = computed(() => (smallOpen.value ? [...readout.value.roles, ...readout.value.smallRoles] : readout.value.roles));
const moreSessionsOpen = ref(false);
const shownSessions = computed(() => (moreSessionsOpen.value ? [...readout.value.sessions, ...readout.value.smallSessions] : readout.value.sessions));

// A row as its card names it: a run by its name, a conversation by its title, and one the board carries no card for
// (archived, another reader's) by its id. A run's row opens one of its steps' chats, a run having none of its own.
const { agentById } = useAgents();
const titleOf = (key: string): string => {
    const run = cards?.value?.runs.get(key);
    if (run !== undefined) {
        return run.title;
    }
    const agent = agentById(key);
    return agent === undefined ? key : agentDisplayTitle(agent);
};
const open = (key: string): void => {
    const id = cards?.value?.runs.get(key)?.opens ?? key;
    const agent = agentById(id);
    openById(id, agent === undefined ? undefined : agentDisplayTitle(agent));
};
</script>

<template>
    <div class="flex flex-wrap items-start gap-x-8 gap-y-3">
        <div class="flex w-xl max-w-full shrink-0 flex-col gap-1.5">
            <slot name="header" />
            <div class="flex flex-wrap items-start gap-x-8 gap-y-3">
                <!-- The figures that run out, each a meter: its fill says how close, its track the rest of the room. -->
                <div role="group" data-section="gauges" class="flex w-64 max-w-full shrink-0 flex-col gap-2.5">
                    <div v-for="gauge in readout.gauges" :key="gauge.key" class="flex flex-col gap-1">
                        <div v-tooltip.left="warned(gauge.hint, gauge.warn)" data-figure class="flex cursor-help flex-col gap-1">
                            <div class="flex items-baseline gap-2 text-2xs">
                                <span class="shrink-0 text-muted">{{ gauge.label }}</span>
                                <span class="ml-auto truncate tabular-nums" :class="gauge.warn ? `text-warning` : `text-content`">{{ gauge.detail }}</span>
                            </div>
                            <Meter :value="gauge.fraction" :tone="gauge.warn ? `warning` : `accent`" :label="gauge.label" :valuetext="gauge.detail" />
                        </div>
                        <template v-if="gauge.key === `memory`">
                            <dl
                                v-if="readout.memoryRows.length > 0"
                                data-section="memory-accounting"
                                v-tooltip.left="{ title: t(`agents.liveMetrics.accountingLabel`), note: t(`agents.liveMetrics.accountingNote`) }"
                                :aria-label="t(`agents.liveMetrics.accountingLabel`)"
                                class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 pt-1 text-2xs"
                            >
                                <template v-for="row in readout.memoryRows" :key="row.key">
                                    <dt class="text-muted">{{ row.label }}</dt>
                                    <dd class="text-right whitespace-nowrap tabular-nums" :class="row.excluded ? `text-muted` : `text-content`">
                                        {{ row.value }}
                                    </dd>
                                </template>
                            </dl>
                        </template>
                    </div>
                </div>

                <dl role="group" data-section="figures" class="grid w-72 max-w-full shrink-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-2xs">
                    <template v-for="figure in readout.figures" :key="figure.key">
                        <dt v-tooltip.left="warned(figure.hint, figure.warn)" class="cursor-help text-muted">{{ figure.label }}</dt>
                        <dd
                            class="truncate text-right tabular-nums"
                            :class="figure.warn ? `text-warning` : `text-content`"
                            v-tooltip.bottom.overflow="figure.value"
                        >
                            {{ figure.value }}
                        </dd>
                    </template>
                </dl>
            </div>
        </div>

        <!-- One kind a row, so the eye runs down names and sizes alike; the small kinds fold behind a line that sums them. -->
        <div v-if="readout.roles.length > 0" role="group" data-section="roles" class="flex w-72 max-w-full shrink-0 flex-col gap-1.5">
            <div class="flex h-8 shrink-0 items-center">
                <SectionHeader
                    :label="t(`agents.liveMetrics.rolesLabel`)"
                    density="dense"
                    :heading="4"
                    class="cursor-help"
                    v-tooltip.left="rolesTip"
                />
            </div>
            <div
                v-for="role in shownRoles"
                :key="role.key"
                data-figure
                class="grid grid-cols-[minmax(0,8rem)_minmax(1.5rem,1fr)_4.5rem] items-center gap-2 text-2xs"
            >
                <span class="truncate text-muted">{{ role.label }}</span>
                <Meter :value="role.share" />
                <span class="text-right whitespace-nowrap tabular-nums text-content">{{ role.value }}</span>
            </div>
            <button
                v-if="readout.smallRoles.length > 0"
                type="button"
                data-small-roles
                :class="ui.textButton({ tone: `subtle`, size: `xs` }, `flex items-center self-start`)"
                :aria-expanded="smallOpen"
                @click="smallOpen = !smallOpen"
            >
                <Icon :name="smallOpen ? `chevron-down` : `chevron-right`" class="shrink-0 text-2xs" />
                {{
                    smallOpen
                        ? t(`agents.liveMetrics.smallRolesHide`)
                        : t(
                              `agents.liveMetrics.smallRoles`,
                              { count: readout.smallRoles.length, size: formatBinaryBytes(readout.smallRolesBytes) },
                              readout.smallRoles.length,
                          )
                }}
            </button>
        </div>

        <!-- One conversation a row, its memory against the heaviest's and its CPU beside it; tinted when it holds a
             quarter of the box. Its title opens it; its whole reading is on hover. -->
        <div
            v-if="readout.sessions.length > 0 || readout.rest !== undefined"
            role="group"
            data-section="sessions"
            class="flex w-80 max-w-full shrink-0 flex-col gap-1.5"
        >
            <div class="flex h-8 shrink-0 items-center">
                <SectionHeader
                    :label="t(`agents.liveMetrics.sessionsLabel`)"
                    density="dense"
                    :heading="4"
                    class="cursor-help"
                    v-tooltip.left="sessionsTip"
                />
            </div>
            <div
                v-for="session in shownSessions"
                :key="session.key"
                data-figure
                class="grid grid-cols-[minmax(0,1fr)_minmax(1.5rem,3rem)_4.5rem_3rem] items-center gap-2 text-2xs"
            >
                <!-- The text's own height, not the recipe's tap target, so these rows keep the kinds' pitch beside them. -->
                <button
                    type="button"
                    :class="ui.textButton({ tone: `quiet`, size: `xs`, flush: true }, `min-w-0 max-w-full`)"
                    v-tooltip.top="session.tip"
                    @click="open(session.key)"
                >
                    <Icon v-if="session.subagents" name="subagents" data-with-subagents class="mr-1 shrink-0" />
                    <span class="truncate">{{ titleOf(session.key) }}</span>
                </button>
                <Meter :value="session.share" :tone="session.heavy ? `warning` : `accent`" />
                <span class="text-right whitespace-nowrap tabular-nums" :class="session.heavy ? `text-warning` : `text-content`">{{
                    session.value
                }}</span>
                <span class="text-right whitespace-nowrap tabular-nums text-muted">{{ session.cpu ?? `–` }}</span>
            </div>
            <button
                v-if="readout.smallSessions.length > 0"
                type="button"
                data-small-sessions
                :class="ui.textButton({ tone: `subtle`, size: `xs` }, `flex items-center self-start`)"
                :aria-expanded="moreSessionsOpen"
                @click="moreSessionsOpen = !moreSessionsOpen"
            >
                <Icon :name="moreSessionsOpen ? `chevron-down` : `chevron-right`" class="shrink-0 text-2xs" />
                {{
                    moreSessionsOpen
                        ? t(`agents.liveMetrics.smallSessionsHide`)
                        : t(
                              `agents.liveMetrics.smallSessions`,
                              { count: readout.smallSessions.length, size: formatBinaryBytes(readout.smallSessionsBytes) },
                              readout.smallSessions.length,
                          )
                }}
            </button>
            <!-- What no card counts, then every process: the rows above and the first add up to the second. -->
            <div v-if="readout.rest !== undefined" data-figure data-rest class="grid grid-cols-[minmax(0,1fr)_4.5rem_3rem] items-center gap-2 text-2xs">
                <span v-tooltip.top="readout.rest.tip" class="cursor-help truncate text-muted">{{ t(`agents.liveMetrics.restLabel`) }}</span>
                <span class="text-right whitespace-nowrap tabular-nums text-content">{{ readout.rest.value }}</span>
                <span class="text-right whitespace-nowrap tabular-nums text-muted">{{ readout.rest.cpu ?? `–` }}</span>
            </div>
            <div
                v-if="readout.total !== undefined"
                data-figure
                data-total
                class="grid grid-cols-[minmax(0,1fr)_4.5rem_3rem] items-center gap-2 border-t border-line-subtle pt-1.5 text-2xs"
            >
                <span v-tooltip.top="readout.total.tip" class="cursor-help truncate text-muted">{{ t(`agents.liveMetrics.totalLabel`) }}</span>
                <span class="text-right whitespace-nowrap tabular-nums text-content">{{ readout.total.value }}</span>
                <span class="text-right whitespace-nowrap tabular-nums text-muted">{{ readout.total.cpu ?? `–` }}</span>
            </div>
        </div>
    </div>
</template>
