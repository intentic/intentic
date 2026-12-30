<!-- A running listening session in one line, under its source's name: who started it (the conversation, a link to it, or
     "by hand" for one started from the editor or `host-audio`), then how long it has run, when it stops by itself and
     whether its sound is being kept (hearing.ts `sessionFacts`). -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { sessionFacts } from "../../../models/sandbox/audio/hearing";
import { agentById } from "../../../models/fleet/useAgents-fleet";

const { session, brief = false } = defineProps<{
    session: ListeningSession;
    /** On a phone's line: without the time it stops by itself, which its own screen says. */
    brief?: boolean;
}>();

const t = useT();
const now = useNow(true, 1_000);
const facts = computed(() => sessionFacts(session, now.value, brief));
const starter = computed(() => {
    const id = session.conversationId;
    return id === undefined ? undefined : { to: here(page.agent(id)), name: agentById(id)?.title ?? id };
});
</script>

<template>
    <span>
        <RouterLink v-if="starter" :to="starter.to" :class="ui.textButton({ inline: true })" @click.stop>{{ starter.name }}</RouterLink>
        <template v-else>{{ t(`sandbox.listening.byHand`) }}</template>
        <!-- Each fact kept whole, so a line too narrow for all of them breaks between facts rather than inside one. -->
        <template v-for="fact in facts" :key="fact"> · <span class="whitespace-nowrap">{{ fact }}</span></template>
    </span>
</template>
