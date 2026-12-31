<!-- One need alone on a screen (`/needs/<id>`): what the Android app opens in its WebView for a need its own screens cannot
     draw. Everywhere else a need is answered on its card in the chat that raised it, where this card's title leads. -->
<script setup lang="ts">
import { EmptyState, Page, PageHeader } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, provide } from "vue";
import { useRoute } from "vue-router";
import { z } from "zod";
import { CARD_TITLE_PRESS } from "../../components/ChatCard.vue";
import { showById } from "../../models/fleet/useAgents-actions";
import { useNeeds } from "../../models/needs/useNeeds";
import NeedCard from "./NeedCard.vue";

const t = useT();
const route = useRoute();
const { byId, isLoading } = useNeeds();

// A repeated or missing id names nothing.
const needId = computed(() => z.string().catch(``).parse(route.params[`need`]));
const need = computed(() => byId(needId.value));

provide(
    CARD_TITLE_PRESS,
    computed(() => {
        const raised = need.value;
        return raised === undefined ? undefined : { label: t(`chat.askDock.openChat`), press: () => showById(raised.conversationId) };
    }),
);
</script>

<template>
    <Page>
        <PageHeader :title="t(`agents.agentStatus.seeWhatItNeeds`)" />
        <NeedCard v-if="need" :need-id="need.id" />
        <EmptyState v-else-if="!isLoading" size="page" icon="check-circle" :title="t(`needs.card.gone`)" />
    </Page>
</template>
