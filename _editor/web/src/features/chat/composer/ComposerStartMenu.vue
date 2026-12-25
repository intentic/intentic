<!-- WHERE A NEW AGENT STARTS, as the list the composer's "Start from" opens (composerStartFrom.ts), over its chip once it is
     set or over More while it is the main line: the same list the Workspace's scope chip opens (WorkspaceScopePicker), for
     a start rather than a look: the shared workspace's main line, each repository's branches, the copies a new agent can
     start on. -->
<script setup lang="ts">
import { ResponsiveOverlay, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { ViewScope } from "../../../app/workspaceScope";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { startOnBranch, startOnCopy, startOnMainLine } from "../../../models/fleet/branches/branchStart";
import { useAgents } from "../../../models/fleet/useAgents";
import WorkspaceScopePicker from "../../../parts/workspace/scope/WorkspaceScopePicker.vue";
import type { useStartFrom } from "./composerStartFrom";

const t = useT();

const { start, conversation, anchor, cross } = defineProps<{
    start: ReturnType<typeof useStartFrom>;
    conversation: Conversation;
    anchor: HTMLElement | undefined;
    cross: `start` | `end`;
}>();

const { mobile } = useDevice();
const { agentById } = useAgents();

const pick = (picked: ViewScope): void => {
    start.open.value = false;
    const { agent, repo, branch } = picked;
    const origin = agent === undefined ? undefined : agentById(agent);
    if (branch !== undefined) {
        startOnBranch(conversation, { repo, branch });
    } else if (origin !== undefined) {
        startOnCopy(conversation, origin);
    } else {
        startOnMainLine(conversation);
    }
};
</script>

<template>
    <ResponsiveOverlay
        v-model="start.open.value"
        :anchor="anchor"
        :cross="cross"
        :header="t(`chat.composerMore.startFrom`)"
        panel-class="w-[23rem] max-w-[calc(100vw-1rem)]"
    >
        <WorkspaceScopePicker
            :current="start.scope.value"
            purpose="start"
            :main-line="start.mainLine.value"
            :autofocus="!mobile"
            @pick="pick"
            @close="start.open.value = false"
        />
    </ResponsiveOverlay>
</template>
