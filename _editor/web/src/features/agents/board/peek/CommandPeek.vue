<!-- The command a card's permission is about, whole, under the line that asks for it (CardPermissionAsk), drawn as the chat draws
     it: nobody should have to allow a command they have not seen. -->
<script setup lang="ts">
import { computed } from "vue";
import CommandPlace from "../../../../components/card/CommandPlace.vue";
import ChatCommandBlock from "../../../../components/ChatCommandBlock.vue";
import { answerableAsk } from "../../../../models/fleet/presses/boardAnswer";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

const { agent } = defineProps<{ agent: FleetAgent }>();

const ask = computed(() => answerableAsk(agent));
</script>

<template>
    <div class="flex flex-col gap-1.5 text-2xs text-muted empty:hidden" data-peek-body>
        <template v-if="ask?.program !== undefined">
            <p v-if="ask.ask !== ``" class="break-words text-content">{{ ask.ask }}</p>
            <CommandPlace :cwd="ask.program.cwd" :environment="ask.program.in" />
            <ChatCommandBlock :program="ask.program" still data-command-peek />
        </template>
    </div>
</template>
