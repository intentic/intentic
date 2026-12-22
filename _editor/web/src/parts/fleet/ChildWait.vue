<script setup lang="ts">
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import { formatWhen, Icon, type IconName, Meter } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { agentDisplayTitle, agentStatusMeta, subagentStatusMeta } from "../../models/agent-status/agentStatus-meta";
import { subagentTitle } from "../../models/fleet/board/childFold";
import { waitAccountName, waitLeft, waitLine } from "../../models/fleet/launches/childWait";
import { useSubagentRoster } from "../../models/fleet/subagentRoster";
import { useAgents } from "../../models/fleet/useAgents";
import { meterFill, meterTint, meterTrack, usageTone } from "../../models/providers/usage/usageStatus";

// WHY A SUBAGENT HAS NOT STARTED, DRAWN: one short line saying what it starts on, and under it the one picture of that
// reason: each account's meter as every allowance in the app is drawn, with what holds it back in the warning ink; the
// siblings it follows, with how each stands; the seats taken; the memory it is short of. It took the place of the
// sandbox's own paragraph, which is written for the parent agent (subagent-wait.ts).

const props = defineProps<{
    wait: SubagentWait;
    // Whose accounts these are: the subagent's own provider.
    provider: AgentProvider;
}>();

const t = useT();
const now = useNow(() => true, 30_000);
const { sessions } = useSubagentRoster();
const { agentById } = useAgents();

const accounts = computed(() =>
    (props.wait.on === `allowance` ? props.wait.accounts : []).map((account) => ({
        name: waitAccountName(account, props.provider),
        // Meters are drawn from what is spent, as the plan limits are read; what is left is the fill.
        spent: account.leftPercent === undefined ? undefined : 100 - account.leftPercent,
        left: account.leftPercent,
        agents: account.most === undefined ? `${account.running}` : `${account.running}/${account.most}`,
        // It has allowance to spare and is at the most agents it takes just now: that, not the meter, is the reason.
        full: account.most !== undefined,
        reopens: waitLeft(account.reopensAt, now.value),
        reopensAt: account.reopensAt,
    })),
);

interface Sibling {
    readonly id: string;
    readonly title: string;
    readonly glyph: { readonly icon: IconName; readonly spin?: boolean; readonly label: string; readonly class: string };
}
const siblings = computed<Sibling[]>(() => {
    if (props.wait.on !== `siblings`) {
        return [];
    }
    const { ids, stuck } = props.wait;
    return ids.map((id) => {
        const session = sessions.value.find((entry) => entry.id === id);
        const agent = agentById(id);
        const meta = session === undefined ? agentStatusMeta(agent?.status ?? `idle`) : subagentStatusMeta(session.status);
        return {
            id,
            title: agent === undefined ? ((session && subagentTitle(session)) ?? t(`shared.subagent`)) : agentDisplayTitle(agent),
            glyph: stuck?.includes(id) === true ? { icon: `exclamation-triangle`, label: t(`agents.childWait.stuck`), class: `text-warning` } : meta,
        };
    });
});

// When a wholly spent allowance is back; how long is what the reader came for, the hour is its hover.
const back = computed(() => (props.wait.on === `allowance` ? waitLeft(props.wait.at, now.value) : undefined));
const place = computed(() => (props.wait.on === `memory` || props.wait.on === `disk` ? props.wait.place : undefined));
const seats = computed(() =>
    props.wait.on === `seat` && props.wait.running !== undefined && props.wait.most !== undefined ? { running: props.wait.running, most: props.wait.most } : undefined,
);
// Past this many, a row of dots is counted no faster than the figure beside it is read.
const MOST_PIPS = 12;
</script>

<template>
    <div class="@container flex min-w-0 flex-1 flex-col gap-1.5 text-2xs" data-child-wait>
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <p class="text-muted">{{ waitLine(wait) }}</p>
            <span
                v-if="back !== undefined && wait.on === `allowance`"
                class="flex items-center gap-1 text-subtle tabular-nums"
                v-tooltip.top="{ title: t(`agents.childWait.reopens`), note: formatWhen(wait.at ?? 0, now) }"
            >
                <Icon name="refresh" class="shrink-0" role="img" :aria-label="t(`agents.childWait.reopens`)" />{{ back }}
            </span>
            <span v-if="seats !== undefined" class="flex items-center gap-1.5 text-subtle tabular-nums">
                <span v-if="seats.most <= MOST_PIPS" class="flex items-center gap-1" aria-hidden="true">
                    <span v-for="seat in seats.most" :key="seat" class="size-1.5 rounded-full" :class="seat <= seats.running ? `bg-warning` : `bg-content/15`" />
                </span>
                {{ seats.running }}/{{ seats.most }}
            </span>
            <span v-if="place !== undefined" class="ml-auto text-subtle tabular-nums">{{ t(`agents.childWait.inLine`) }} {{ place.at }}/{{ place.of }}</span>
        </div>

        <!-- An account a line: whose, how much is left, how many spend it, when it reopens. The figure that holds the
             child back wears the ink; the others stay quiet. Where it is narrow the bar gives way to the name. -->
        <ul v-if="accounts.length > 0" class="flex flex-col gap-1">
            <li v-for="account in accounts" :key="account.name" class="flex min-w-0 items-center gap-3 text-subtle tabular-nums">
                <span class="min-w-0 flex-1 truncate" v-tooltip.top.overflow="account.name">{{ account.name }}</span>
                <span class="flex w-8 shrink-0 items-center gap-2 @xs:w-24">
                    <template v-if="account.spent !== undefined">
                        <span class="hidden h-1 flex-1 overflow-hidden @xs:block rounded-full" :class="meterTrack(account.spent)" aria-hidden="true">
                            <span
                                class="ui-meter-fill block h-full rounded-full"
                                :class="account.full ? `text-subtle` : usageTone(account.spent)"
                                :style="{ width: `${meterFill(account.spent)}%`, ...(account.full ? {} : meterTint(account.spent)) }"
                            />
                        </span>
                        <span class="w-8 text-right" :class="account.full ? `` : `text-content`">{{ account.left }}%</span>
                    </template>
                </span>
                <span
                    class="flex w-9 shrink-0 items-center gap-1"
                    :class="account.full ? `font-medium text-warning` : ``"
                    v-tooltip.top="account.full ? t(`agents.childWait.atMost`) : t(`agents.childWait.running`)"
                >
                    <Icon name="users" class="shrink-0" role="img" :aria-label="t(`agents.childWait.running`)" />{{ account.agents }}
                </span>
                <span
                    class="flex w-16 shrink-0 items-center gap-1"
                    v-tooltip.top="account.reopensAt === undefined ? undefined : { title: t(`agents.childWait.reopens`), note: formatWhen(account.reopensAt, now) }"
                >
                    <template v-if="account.reopens !== undefined">
                        <Icon name="refresh" class="shrink-0" role="img" :aria-label="t(`agents.childWait.reopens`)" />{{ account.reopens }}
                    </template>
                </span>
            </li>
        </ul>

        <ul v-else-if="siblings.length > 0" class="flex flex-col gap-1">
            <li v-for="sibling in siblings" :key="sibling.id" class="flex min-w-0 items-center gap-1.5 text-content">
                <Icon :name="sibling.glyph.icon" :spin="sibling.glyph.spin" role="img" :aria-label="sibling.glyph.label" class="shrink-0" :class="sibling.glyph.class" />
                <span class="min-w-0 truncate">{{ sibling.title }}</span>
                <span v-if="sibling.glyph.class === `text-warning`" class="shrink-0 text-warning">{{ sibling.glyph.label }}</span>
            </li>
        </ul>

        <!-- Fills as memory frees: full is when it starts. -->
        <div v-else-if="wait.on === `memory`" class="flex items-center gap-2 text-subtle tabular-nums">
            <Meter v-if="wait.freeBytes !== undefined" :value="wait.freeBytes / wait.needBytes" tone="warning" class="w-24 shrink-0" />
            <span v-if="wait.freeBytes !== undefined">{{ formatBinaryBytes(wait.freeBytes) }} / {{ formatBinaryBytes(wait.needBytes) }}</span>
            <span v-else>{{ formatBinaryBytes(wait.needBytes) }}</span>
        </div>
    </div>
</template>
