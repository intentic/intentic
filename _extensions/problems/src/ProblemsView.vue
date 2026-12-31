<script setup lang="ts">
import {
    appLink,
    Button,
    Icon,
    messageOr,
    Notice,
    type NoticeModel,
    NoticeStack,
    Row,
    RowGroup,
    SkeletonRows,
    SplitView,
    StatusBadge,
    timeAgo,
    ui,
    useAsyncAction,
    useNow,
    useRemembered,
} from "@intentic/extension-ui";
import { computed, ref } from "vue";
import FindingRow from "./FindingRow.vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { sectionsOf } from "./sections";
import { maintainer, type RunPress, useProblems } from "./useProblems";
import type { ConnectionState, Finding, Watch } from "./wire";

// What is wrong with the product and the services behind it, in the order it owes a decision: what nobody is on, what an
// agent waits on the reader for, the owner's own steps, then what needs nobody. Everything that is read, and how it stands,
// comes last. Rows come from the backend's last round; this page only presses.

const { snapshot, error, isPending, refresh, fix, press, wire } = useProblems();
const api = host();
const now = useNow(true, 60_000);
const { notice: pressNotice, run } = useAsyncAction();
const maintains = computed(maintainer);

const connections = computed<readonly ConnectionState[]>(() => snapshot.value?.connections ?? []);
const watches = computed<readonly Watch[]>(() => snapshot.value?.watches ?? []);
const many = computed(() => connections.value.length > 1);

const sections = computed(() => sectionsOf(snapshot.value?.findings ?? [], now.value));
const inSection = (id: string): readonly Finding[] => sections.value.find((section) => section.id === id)?.findings ?? [];
const open = computed(() => sections.value.filter(({ id }) => id !== `watched` && id !== `away`));
const quiet = computed(() => inSection(`watched`));
const away = computed(() => inSection(`away`));
const showAway = useRemembered(`problems.away`, false, `look`);

const groups = computed(() => [
    ...open.value,
    ...(showAway.value && away.value.length > 0 ? [{ id: `away` as const, findings: away.value }] : []),
]);

// One row open at a time. The Inbox's row opens its finding here (`?finding=`), and the address says which is open, so the
// way back to the page opens it again.
const opened = computed<string | undefined>({
    get: () => api.route.query()[`finding`],
    set: (finding) => api.route.setQuery({ finding }),
});

// Everything that is read, one line each: a PostHog project, a feed, a check.
const STATES = { ok: `success`, failing: `warning`, problem: `danger`, unread: `neutral` } as const;
const said = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== ``).join(` · `);
const hostOf = (url: string): string | undefined => (URL.canParse(url) ? new URL(url).host : undefined);
const read = computed(() => [
    ...connections.value.map(({ id, host: address, project, polledAt, problems }) => ({
        key: `posthog:${id}`,
        name: many.value ? `PostHog ${id}` : `PostHog`,
        about: said([project ?? hostOf(address), polledAt === undefined ? undefined : t(`view.readAt`, { when: timeAgo(polledAt, { now: now.value }) })]),
        state: polledAt === undefined ? (`unread` as const) : problems.length === 0 ? (`ok` as const) : (`failing` as const),
    })),
    ...watches.value.map(({ key, name, repo, url, state }) => ({ key, name, about: said([repo, hostOf(url)]), state })),
]);

const listNotice = computed<NoticeModel | undefined>(() => (error.value === undefined ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: error.value }));

// What PostHog would not say on its last round, one line each: a list that failed leaves the rest standing.
const unread = computed(() =>
    connections.value.flatMap(({ id, problems }) =>
        problems.map(({ source, message }) => ({
            key: `${id}:${source}`,
            text: t(`view.problem`, { connection: id, source: source === `connection` ? t(`view.connectionSource`) : t(`source.${source}`), message }),
        })),
    ),
);

const busy = ref<string | undefined>(undefined);
const during = async (id: string, work: () => Promise<void>): Promise<void> => {
    busy.value = id;
    try {
        await work();
    } finally {
        busy.value = undefined;
    }
};

const startFix = (finding: Finding, asked: RunPress): Promise<void> =>
    during(finding.id, async () => {
        try {
            await fix.mutateAsync({ finding, press: asked });
        } catch (failure) {
            pressNotice.value = { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(failure, ``) };
        }
    });

const pressOn = (finding: Finding, verb: Parameters<typeof press.mutateAsync>[0]["verb"]): void =>
    void run(() => during(finding.id, async () => void (await press.mutateAsync({ finding, verb }))), t(`view.pressFailed`));

const wireHere = (connection: string): void =>
    void run(
        () =>
            during(connection, async () => {
                const { created } = await wire.mutateAsync(connection);
                pressNotice.value = { tone: `success`, title: t(`row.wired`, { count: created }, created) };
            }),
        t(`view.pressFailed`),
    );

const cardLink = (card: string) => appLink(api.href(api.links.capabilities(card)), () => api.navigate(api.links.capabilities(card)));
</script>

<template>
    <SplitView :title="t(`title`)" scroll="page">
        <template #actions>
            <Button v-if="read.length > 0" :label="t(`view.refresh`)" size="small" tier="quiet" :loading="refresh.isPending.value" @click="refresh.mutate()">
                <template #icon><Icon name="refresh" class="text-2xs" /></template>
            </Button>
        </template>

        <template #strips>
            <NoticeStack :of="[pressNotice, listNotice]" />
            <Notice v-for="problem in unread" :key="problem.key" tone="warning">{{ problem.text }}</Notice>
        </template>

        <template #detail>
            <RowGroup v-if="isPending" role="status" aria-busy="true">
                <span class="sr-only">{{ t(`view.reading`) }}</span>
                <SkeletonRows :rows="3" description control />
            </RowGroup>

            <div v-else-if="read.length === 0" :class="ui.emptyState(`flex flex-col items-center gap-3 py-8`)">
                <p>{{ t(`view.nothingWatched`) }}</p>
                <div class="flex flex-wrap justify-center gap-2">
                    <Button as="a" v-bind="cardLink(`posthog`)" size="small" tier="accent">{{ t(`view.connect`) }}</Button>
                    <Button as="a" v-bind="cardLink(`problem-feed`)" size="small" tier="quiet">{{ t(`view.connectFeed`) }}</Button>
                </div>
            </div>

            <div v-else class="flex flex-col gap-4">
                <p v-if="open.length === 0" :class="ui.emptyState(`py-6`)">{{ t(`view.allClear`) }}</p>
                <RowGroup v-for="group in groups" :key="group.id" :label="t(`section.${group.id}`)">
                    <FindingRow
                        v-for="finding in group.findings"
                        :key="finding.id"
                        :finding="finding"
                        :section="group.id"
                        :now="now"
                        :many="many"
                        :maintains="maintains"
                        :busy="busy"
                        :open="opened === finding.id"
                        @update:open="(next: boolean) => (opened = next ? finding.id : undefined)"
                        @fix="startFix"
                        @press="pressOn"
                        @wire="wireHere"
                    />
                </RowGroup>
                <Button
                    v-if="away.length > 0"
                    class="self-start"
                    :label="showAway ? t(`view.leaveAway`) : t(`view.showAway`, { count: away.length })"
                    size="small"
                    tier="quiet"
                    @click="showAway = !showAway"
                />

                <RowGroup :label="t(`section.watched`)">
                    <FindingRow
                        v-for="finding in quiet"
                        :key="finding.id"
                        :finding="finding"
                        section="watched"
                        :now="now"
                        :many="many"
                        :maintains="maintains"
                        :busy="busy"
                        :open="opened === finding.id"
                        @update:open="(next: boolean) => (opened = next ? finding.id : undefined)"
                        @fix="startFix"
                        @press="pressOn"
                        @wire="wireHere"
                    />
                    <Row v-for="{ key, name, about, state } in read" :key="key" :title="name" :description="about" density="compact">
                        <template #control><StatusBadge :variant="STATES[state]" :label="t(`state.${state}`)" size="sm" /></template>
                    </Row>
                </RowGroup>
            </div>
        </template>
    </SplitView>
</template>
