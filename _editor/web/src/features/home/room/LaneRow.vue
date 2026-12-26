<!-- One piece of a request's work: which sandbox does it, what it is doing or waiting for, and how it stands. The row opens that
     conversation here, read from where it runs; one its sandbox's owner has yet to allow opens where they do. -->
<script setup lang="ts">
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { formatElapsed, Icon, SandboxLogo } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import { currentAction } from "../../../models/agent-status/agentStatus-meta";
import { sandboxNow } from "../../../models/agent-status/sandboxClock";
import type { HomeLane } from "../../../models/home/requests/homeLanes";
import { contactsHrefIn } from "../../../models/sandbox/sandboxNav";
import { laneLook } from "./laneLook";
import { useLaneSandbox } from "./laneSandbox";

const { lane, card } = defineProps<{ lane: HomeLane; card: Pick<AgentSummary, `activity` | `startedAt`> | undefined }>();

const t = useT();
const route = useRoute();
const box = useLaneSandbox(() => lane);
const look = computed(() => laneLook(lane));

const name = computed(() => box.value?.name ?? lane.title ?? t(`home.room.here`));
// What it waits for or why it failed in its own words, else the step it is on, else what it was asked.
const doing = computed(
    () => lane.says ?? (lane.stage === `working` ? currentAction(card?.activity) : undefined) ?? (lane.sandbox === undefined ? undefined : lane.title),
);
const clocked = computed(() => lane.stage === `working` || lane.stage === `checking`);
const now = useNow(() => clocked.value);
const elapsed = computed(() => formatElapsed(Math.max(0, sandboxNow(now.value) - lane.startedAt) / 1000));

const to = computed(() => {
    const { conversationId, sandbox, stage } = lane;
    if (stage === `allow` && sandbox?.id !== undefined) {
        return contactsHrefIn(sandbox.id);
    }
    return conversationId === undefined || (sandbox !== undefined && sandbox.id === undefined)
        ? undefined
        : { path: route.path, query: homeTalkQuery({ conversationId, sandboxId: sandbox?.id }) };
});
</script>

<template>
    <li class="contents" :data-lane-stage="lane.stage">
        <component
            :is="to === undefined ? `div` : RouterLink"
            v-bind="to === undefined ? {} : { to }"
            class="col-span-full grid min-h-9 grid-cols-subgrid items-center rounded-lg px-2 py-1.5 text-xs max-md:min-h-11"
            :class="{ 'ui-row-select': to !== undefined }"
        >
            <SandboxLogo v-if="box" :size="18" :image="box.image" :name="box.name" class="shrink-0" />
            <Icon v-else name="subagents" class="w-4.5 shrink-0 text-center text-xs text-subtle" />
            <span class="truncate text-content" :class="doing === undefined ? 'col-span-2' : '@max-lg:col-span-2'">{{ name }}</span>
            <!-- Beside the name on a wide sheet, under it on a narrow one. -->
            <span v-if="doing !== undefined" class="truncate @max-lg:order-last @max-lg:col-span-3 @max-lg:col-start-2" :class="look.tone === `ask` ? 'text-content' : 'text-muted'">{{ doing }}</span>
            <span class="flex items-center justify-end gap-3 text-2xs">
                <span v-if="lane.workers > 0" class="flex items-center gap-1 text-subtle tabular-nums" v-tooltip.top="t(`home.room.workers`, { count: lane.workers }, lane.workers)">
                    <Icon name="subagents" class="text-2xs" />{{ lane.workers }}
                </span>
                <span v-if="clocked" class="text-muted tabular-nums">{{ elapsed }}</span>
                <span v-else class="flex items-center gap-1.5" :class="look.ink"><Icon v-if="look.icon" :name="look.icon" class="text-2xs" />{{ look.label }}</span>
            </span>
        </component>
    </li>
</template>
