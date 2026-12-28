<!-- The Network's section of the sandbox's Settings: what the feed reads, the sandboxes it follows, what this sandbox
     publishes, and how the curator reads. A body only: the Settings page draws the header. The feed is the rail's
     (NetworkView.vue). -->
<script setup lang="ts">
import { messageOr, NoticeStack, type NoticeModel, RowGroup, SegmentedControl, SkeletonRows } from "@intentic/extension-ui";
import { computed } from "vue";
import CurationTab from "./CurationTab.vue";
import PeersTab from "./PeersTab.vue";
import PublishedTab from "./PublishedTab.vue";
import { t } from "./i18n.js";
import RolesTab from "./RolesTab.vue";
import SourcesTab from "./SourcesTab.vue";
import { failingSources } from "./diagnosis";
import { host } from "./host";
import { useNetwork } from "./useNetwork";
import type { Source } from "./wire";

const { snapshot, refresh, add, remove, toggle, starter, publish, withdraw, retract, shelters, syncRoles, release, save, discover } = useNetwork();
type Tab = `sources` | `peers` | `published` | `roles` | `curation`;
const TABS: readonly Tab[] = [`sources`, `peers`, `published`, `roles`, `curation`];
// The tab lives in the address (`?section=`, as the Settings page's own sections do), so the Feed's warning and any
// other link can land on one; Sources, the default, leaves it bare.
const tab = computed<Tab>({
    get: () => TABS.find((name) => name === host().route.query()[`section`]) ?? `sources`,
    set: (next) => host().route.setQuery({ section: next === `sources` ? undefined : next }),
});
const tabs = computed(() => [
    { value: `sources` as const, label: t(`tabs.sources`), icon: `link` as const, badge: failingSources(snapshot.data.value?.sources ?? []).length || undefined, tone: `warning` as const },
    { value: `peers` as const, label: t(`tabs.peers`), icon: `users` as const, badge: snapshot.data.value?.peers.filter((peer) => peer.state !== `ok`).length || undefined, tone: `warning` as const },
    { value: `published` as const, label: t(`tabs.published`), icon: `upload` as const, badge: snapshot.data.value?.publishing.waiting.length || undefined, tone: `info` as const },
    { value: `roles` as const, label: t(`tabs.roles`), icon: `server` as const },
    { value: `curation` as const, label: t(`tabs.curation`), icon: `sparkles` as const },
]);

const data = computed(() => snapshot.data.value);
const busy = computed(() => add.isPending.value || remove.isPending.value || toggle.isPending.value || refresh.isPending.value || starter.isPending.value);
const pressError = computed(() => [add, remove, toggle, refresh, starter, publish, withdraw, retract, shelters, syncRoles, release, save, discover].map((press) => press.error.value).find((error) => error !== null));
const notices = computed<readonly (NoticeModel | undefined)[]>(() => [
    snapshot.error.value === null ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: messageOr(snapshot.error.value, ``) },
    pressError.value === undefined ? undefined : { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(pressError.value, ``) },
]);

const onAdd = (kind: Source[`kind`], address: string, label: string): void => add.mutate({ kind, address, label });
</script>

<template>
    <div class="flex flex-col gap-4">
        <NoticeStack :of="notices" />
        <SegmentedControl v-model="tab" :options="tabs" variant="underline" />
        <RowGroup v-if="data === undefined" role="status" aria-busy="true">
            <SkeletonRows :rows="4" description />
        </RowGroup>
        <template v-else>
            <SourcesTab
                v-if="tab === `sources`"
                :sources="data.sources"
                :relays="data.settings.nostrRelays"
                :can-write="data.canWrite"
                :busy="busy"
                :reading="data.reading"
                :saving="save.isPending.value"
                @add="onAdd"
                @refresh="(id: string | undefined) => refresh.mutate(id)"
                @toggle="(id: string, enabled: boolean) => toggle.mutate({ id, enabled })"
                @remove="(id: string) => remove.mutate(id)"
                @starter="starter.mutate()"
                @save="(values) => save.mutate(values)"
            />
            <PeersTab
                v-else-if="tab === `peers`"
                :peers="data.peers"
                :can-write="data.canWrite"
                :busy="busy || release.isPending.value"
                :hits="discover.data.value"
                :searching="discover.isPending.value"
                @follow="(address: string, kind: `intentic` | `intentic4`) => add.mutate({ kind, address, label: `` })"
                @release="(sourceId: string) => release.mutate(sourceId)"
                @search="(type: string, keyword: string) => discover.mutate({ type, keyword })"
            />
            <PublishedTab
                v-else-if="tab === `published`"
                :publishing="data.publishing"
                :can-write="data.canWrite"
                :busy="publish.isPending.value || withdraw.isPending.value || retract.isPending.value || shelters.isPending.value"
                @publish="(type, headline, text, keywords) => publish.mutate({ type, headline: headline || undefined, text, keywords: [...keywords] })"
                @retract="(id: string) => retract.mutate(id)"
                @withdraw="(seq: number) => withdraw.mutate(seq)"
                @shelters="(urls: readonly string[]) => shelters.mutate(urls)"
            />
            <RolesTab v-else-if="tab === `roles`" :roles="data.roles" :settings="data.settings" :can-write="data.canWrite" :saving="save.isPending.value" :syncing="syncRoles.isPending.value" @save="(values) => save.mutate(values)" @sync="syncRoles.mutate()" />
            <CurationTab v-else :settings="data.settings" :can-write="data.canWrite" :saving="save.isPending.value" @save="(values) => save.mutate(values)" />
        </template>
    </div>
</template>
