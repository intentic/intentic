<!-- A stack's figures on its title row (AgentCard), after the title's words, or not at all: a second row holding nothing but
     them doubled the card. Its diff first, then its geek metrics, each only where it fits whole beside what is before it,
     and the metrics only once the diff fits. The slot grows into what the title leaves, and the figures follow a
     zero-width first item, so one that does not fit wraps onto the slot's second line, which the slot's one-line height
     clips, and everything after it goes with it. Never cut, since a cut number reads as a different one; the card's
     peek names both either way (peekFigures.ts). The negative margin takes back the row's gap, so a slot drawn empty
     costs the title nothing.
     Before them, what its runs run on where that is not what the lane's header says (laneUsual.ts). That one is never left
     out: with nothing said, the card would pass for one on the header's. -->
<script setup lang="ts">
import { computed } from "vue";
import { useAuth } from "../../../../../client/auth/useAuth";
import { sessionMark } from "../../../../../models/agent-status/ownership";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { shortModelLabel } from "../../../../../models/providers/shortModelLabel";
import { presenceOthers } from "../../../../../workbench/presence/usePresence";
import SessionMetrics from "../../../metrics/SessionMetrics.vue";
import { cardSetup, type LaneUsual, stackSays } from "../../session/laneUsual";
import CardDiff from "./CardDiff.vue";

const { agent, usual } = defineProps<{ agent: FleetAgent; receipt: boolean; usual?: LaneUsual | undefined }>();

const { user } = useAuth();
const setup = computed(() => cardSetup(agent, sessionMark(agent, user.value?.email, presenceOthers.value)));
const says = computed(() => stackSays(setup.value, usual));
</script>

<template>
    <span v-if="says !== undefined" class="flex h-5.5 shrink-0 items-center gap-1 self-start text-2xs" :class="receipt ? `text-subtle` : `text-content`" data-stack-setup>
        <template v-if="says === `model`">{{ shortModelLabel(setup.model.label) }}</template>
        <template v-else-if="setup.login !== undefined"><Icon :name="setup.login.badge.icon" class="shrink-0 text-2xs" />{{ setup.login.badge.label }}</template>
    </span>
    <span class="-ml-2.5 flex h-5.5 min-w-0 flex-1 basis-0 flex-wrap items-center justify-end self-start overflow-hidden text-2xs text-subtle">
        <span class="w-0" />
        <CardDiff :agent="agent" :receipt="receipt" class="ml-2.5 h-5.5 leading-5.5" />
        <!-- Only for a card of this box, as on the facts line: another box's reading never names it. -->
        <SessionMetrics v-if="agent.sandboxId === undefined" :card="agent.id" class="ml-2.5 h-5.5" />
    </span>
</template>
