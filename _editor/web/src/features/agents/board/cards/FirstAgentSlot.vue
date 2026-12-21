<!-- The first agent's place on a first run's board: the spot in Active its card will arrive in, holding the ways to start it.
     Dashed like every place something will go, so the board reads as the board from the first visit and the first card
     takes this slot's place rather than redrawing the screen around it. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { onBeforeUnmount } from "vue";
import { computerAgents } from "../../../../client/sandbox/useDaemonRoutes";
import { composeAgent, startAgent } from "../../../../models/fleet/agentActions";
import { holdStarters, type Starter } from "../../../../models/starters/starters";
import { registerMark } from "../../../tour/tourMarks";

const t = useT();

const { starters } = defineProps<{ starters: readonly Starter[] }>();

// This slot IS the getting-started step for the first agent, so it leads that step's marks and draws none: the hint that
// used to open over it said what the slot says and covered the composer it fills (2026-12-21).
const mark = registerMark(`agent`, `board`, 3);
// A chat beside the board leaves the starters to it.
const release = holdStarters();
onBeforeUnmount(() => {
    mark.release();
    release();
});
</script>

<template>
    <div class="relative flex flex-col gap-2 rounded-xl border border-dashed border-primary-500/50 bg-primary-600/5 p-3.5" data-reveal>
        <p class="text-xs font-semibold text-content">{{ t(`agents.firstAgentSlot.title`) }}</p>
        <!-- On this computer it works in the reader's own folder, not a copy of it (local/agents/). -->
        <p class="text-2xs leading-snug text-muted">{{ computerAgents ? t(`local.agents.board.firstLine`) : t(`agents.firstAgentSlot.line`) }}</p>
        <!-- Starters fill the composer and never send: the reader sends their own first turn. -->
        <div class="flex flex-wrap gap-1.5">
            <button v-for="starter in starters" :key="starter.label" type="button" class="ui-chip" @click="composeAgent(starter.prompt)">
                {{ starter.label }}
            </button>
            <button type="button" class="ui-chip" @click="startAgent()">
                <Icon name="pencil" class="text-2xs" />{{ t(`agents.firstAgentSlot.writeYourOwn`) }}
            </button>
        </div>
    </div>
</template>
