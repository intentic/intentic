<!-- A watching session in one line, under its camera's name: who started it (the conversation, a link to it, or "by hand"
     for one started from the editor or `host-camera`), then, while it runs, its state when not plain watching, how long it
     has run, when it stops by itself and how many frames it has kept (seeing.ts `watchingFacts`), or once it has stopped,
     why, when and what it kept (`stoppedWords`). `keeps` adds what it keeps: a frame every so often, changes past a share. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import type { WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { agentById } from "../../../models/fleet/useAgents-fleet";
import { keepsWords, stoppedWords, watchingFacts, watchingRunning } from "../../../models/sandbox/camera/seeing";

const { session, keeps = false, brief = false } = defineProps<{
    session: WatchingSession;
    keeps?: boolean;
    /** On a phone's line: who and how long, or when it stopped; its own screen says the rest. */
    brief?: boolean;
}>();

const t = useT();
const live = computed(() => watchingRunning(session));
const now = useNow(live, 1_000);
const facts = computed(() => [...(live.value ? watchingFacts(session, now.value, brief) : stoppedWords(session, now.value, brief)), ...(keeps ? keepsWords(session) : [])]);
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
