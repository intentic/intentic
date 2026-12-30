<script setup lang="ts">
import { appLink, Icon, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";

// What the sandbox recorded this run's agent doing (a payment, a camera opened, a press on the editor), as a count that
// opens those records in Security & changes. Mounted with its open row, so a feed of closed ones reads nothing, and it
// draws nothing until there is something to open. The daemon refuses the trail below maintainer, so nobody else asks.

const { conversationId, from, until } = defineProps<{ conversationId: string; from: number; until: number | undefined }>();

const api = host();
// The daemon's most per page: past it the count is what one page holds.
const LIMIT = 500;
const input = computed(() => ({ actor: conversationId, from, ...(until === undefined ? {} : { to: until }), limit: LIMIT }));
const { query } = api.sandbox.query({
    queryKey: computed(() => api.sandbox.readKey(`audit.list`, input.value)),
    queryFn: () => api.sandbox.rpc.audit.list(input.value),
    enabled: () => [`owner`, `maintainer`].includes(api.sandbox.tier()),
});
const count = computed(() => query.data.value?.records.length ?? 0);

const page = computed(() =>
    api.links.sandboxSettings(`audit`, { query: { agent: conversationId, from: String(from), ...(until === undefined ? {} : { to: String(until) }) } }),
);
const link = computed(() => appLink(api.href(page.value), () => api.navigate(page.value)));
</script>

<template>
    <a v-if="count > 0" v-bind="link" :class="ui.textButton({ size: `xs` })"><Icon name="list-check" class="shrink-0" /> {{ t(`episodeRow.changes`, { count }, count) }}</a>
</template>
