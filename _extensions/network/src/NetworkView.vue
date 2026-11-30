<!-- The Network's rail view: the feed alone, read from the backend's one snapshot. What it reads, who it follows, what it
     publishes and how it curates are configuration, on the sandbox's Settings (NetworkSettingsView.vue). -->
<script setup lang="ts">
import { Button, Icon, messageOr, NoticeStack, type NoticeModel, SkeletonRows, RowGroup, SplitView } from "@intentic/extension-ui";
import { computed } from "vue";
import FeedList from "./FeedList.vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { useNetwork } from "./useNetwork";

const { snapshot, refresh, curate, starter } = useNetwork();

const data = computed(() => snapshot.data.value);
const failing = computed(() => data.value?.sources.filter((source) => source.enabled && source.lastError !== null).length ?? 0);
const pressError = computed(() => [refresh, curate, starter].map((press) => press.error.value).find((error) => error !== null));

// The sandbox's Settings page, on this extension's section.
const openSettings = (): void => {
    const api = host();
    api.navigate(api.links.sandboxSettings(`network`));
};

const notices = computed<readonly (NoticeModel | undefined)[]>(() => [
    snapshot.error.value === null ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: messageOr(snapshot.error.value, ``) },
    pressError.value === undefined ? undefined : { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(pressError.value, ``) },
    failing.value === 0 ? undefined : { tone: `warning`, title: t(`view.failing`, { count: failing.value }, failing.value), action: { label: t(`view.openSources`), run: openSettings } },
]);

const onCurate = async (): Promise<void> => {
    const { conversationId } = await curate.mutateAsync();
    host().chat.openAgent(conversationId);
};
</script>

<template>
    <SplitView :title="t(`feedTitle`)" scroll="page">
        <template #actions>
            <Button v-if="data?.canWrite && data.sources.length > 0" :label="t(`view.refresh`)" size="small" tier="quiet" :loading="refresh.isPending.value || data.reading" @click="refresh.mutate(undefined)">
                <template #icon><Icon name="refresh" class="text-2xs" /></template>
            </Button>
            <Button :label="t(`view.sources`)" size="small" tier="quiet" @click="openSettings">
                <template #icon><Icon name="cog" class="text-2xs" /></template>
            </Button>
        </template>

        <template #strips>
            <NoticeStack :of="notices" />
        </template>

        <template #detail>
            <RowGroup v-if="data === undefined" role="status" aria-busy="true">
                <SkeletonRows :rows="6" description />
            </RowGroup>
            <FeedList
                v-else
                :items="data.items"
                :sources="data.sources"
                :uncurated="data.uncurated"
                :can-write="data.canWrite"
                :curating="curate.isPending.value"
                :reading="data.reading"
                @curate="onCurate"
                @starter="starter.mutate()"
                @sources="openSettings"
            />
        </template>
    </SplitView>
</template>
