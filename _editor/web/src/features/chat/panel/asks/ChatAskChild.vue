<!-- Another chat waiting on the reader, one calling through this chat's card or one its reply named: one line of the dock, who and what for, and the answers the board's card offers. -->
<script setup lang="ts">
import { isOpenNeed } from "@intentic/sandbox-contract/schemas/needs";
import { Button, type IconName } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { answerableAsk } from "../../../../models/fleet/presses/boardAnswer";
import CardPermissionAsk from "../../../../parts/fleet/CardPermissionAsk.vue";
import type { WaitKind } from "../../../../models/conversations/panel/pendingAsks";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../../models/fleet/useAgents";
import ChatDockLine from "../dock/ChatDockLine.vue";
import { useAskDock } from "./askDock";
import NeedsYouList from "../needsYou/NeedsYouList.vue";
import { callerWord } from "./askWords";
import { openChatOf } from "./openChat";

const t = useT();

const props = withDefaults(defineProps<{ agentId: string; kind: WaitKind; canDrive: boolean; askKey: string; icon?: IconName }>(), { icon: `subagents` });

// The page of every ask (AsksView) lists it with no dock around it, on a line of its own.
const dock = useAskDock();
const seat = computed(() => dock?.seat.value ?? ({ seat: `ask`, about: [props.askKey] } as const));
const { agentById } = useAgents();
const agent = computed(() => agentById(props.agentId));
// A permission answered right here, as on the board: Allow once or Skip. Anything else is answered in the child's own chat.
const answersHere = computed(() => props.canDrive && agent.value !== undefined && answerableAsk(agent.value) !== undefined);
// What it asks for, where the answer is a chat away: the oldest of its needs, and how many come after it.
const asked = computed(() => (answersHere.value ? [] : (agent.value?.needs ?? []).filter(isOpenNeed)));
const open = (): void => openChatOf(props.agentId);
</script>

<template>
    <!-- The way to the child's own chat: its title, a side door, when the answer is here; else the one way forward. -->
    <ChatDockLine
        v-if="agent"
        v-bind="seat"
        :icon="icon"
        tone="ask"
        :kind="callerWord(agent, kind, t)"
        :title="agentDisplayTitle(agent)"
        :opens="answersHere ? t(`chat.askDock.openChat`) : undefined"
        :data-ask-line="askKey"
        @open="open"
    >
        <template v-if="asked[0]" #detail>
            <span class="flex min-w-0 items-baseline gap-1.5">
                <span class="min-w-0 truncate" v-tooltip.top.overflow="asked[0].title">{{ asked[0].title }}</span>
                <span v-if="asked.length > 1" class="shrink-0 tabular-nums">+{{ asked.length - 1 }}</span>
            </span>
        </template>
        <template v-if="!answersHere" #actions>
            <Button size="small" thumb tier="accent" @click="open"><Icon name="external-link" />{{ t(`chat.askDock.openChat`) }}</Button>
        </template>
        <template #tail><NeedsYouList /></template>
        <CardPermissionAsk v-if="answersHere" :agent="agent" />
    </ChatDockLine>
</template>
