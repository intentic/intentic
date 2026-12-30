<script setup lang="ts">
import {
    type AgentRunBooking,
    type AgentRunChoice,
    Button,
    Icon,
    messageOr,
    type NoticeModel,
    NoticeStack,
    Row,
    RowGroup,
    SkeletonRows,
    SplitView,
    StatusBadge,
    ui,
    useAsyncAction,
    useNow,
    useRemembered,
} from "@intentic/extension-ui";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { computed, ref } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import ProblemRow from "./ProblemRow.vue";
import { stepLeft } from "./owed";
import { fixCardOf, fixRequestOf, maintainer, OPERATIONS_FIX, useOperations } from "./useOperations";
import type { Problem, Watch } from "./wire";

// What is wrong with the things that run, then everything watched and how it stands.

const { snapshot, error, isPending, refresh, fix, hide } = useOperations();
const api = host();
const now = useNow(true, 60_000);
const { notice: pressNotice, run } = useAsyncAction();
const maintains = computed(maintainer);

const problems = computed(() => (snapshot.value?.problems ?? []).filter((problem) => !problem.hidden));
const hidden = computed(() => (snapshot.value?.problems ?? []).filter((problem) => problem.hidden));
const showHidden = useRemembered(`operations.hidden`, false, `look`);
const watches = computed<readonly Watch[]>(() => snapshot.value?.watches ?? []);

// One row open at a time; the Inbox's row opens its problem here (`?problem=`).
const opened = computed<string | undefined>({
    get: () => api.route.query()[`problem`],
    set: (problem) => api.route.setQuery({ problem }),
});

const listNotice = computed<NoticeModel | undefined>(() => (error.value === undefined ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: error.value }));

const STATES = { ok: `success`, failing: `warning`, problem: `danger`, unread: `neutral` } as const;
const addressOf = (watch: Watch): string => [watch.repo, URL.canParse(watch.url) ? new URL(watch.url).host : undefined].filter((part) => part !== undefined).join(` · `);

const busy = ref<string | undefined>(undefined);

const startFix = async (problem: Problem, pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined): Promise<void> => {
    busy.value = problem.id;
    try {
        const request = { ...fixRequestOf(pick, api.models.agentRun(OPERATIONS_FIX), resume, booking), step: maintains.value ? stepLeft(problem) : undefined };
        await api.chat.launchAgent(fixCardOf(problem), () => fix.mutateAsync({ problem, request }));
    } catch (failure) {
        pressNotice.value = { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(failure, ``) };
    } finally {
        busy.value = undefined;
    }
};

const toggleHidden = (problem: Problem): void => {
    busy.value = problem.id;
    void run(async () => {
        try {
            await hide.mutateAsync(problem);
        } finally {
            busy.value = undefined;
        }
    }, t(`view.pressFailed`));
};
</script>

<template>
    <SplitView :title="t(`title`)" scroll="page">
        <template #actions>
            <Button v-if="watches.length > 0" :label="t(`view.refresh`)" size="small" tier="quiet" :loading="refresh.isPending.value" @click="refresh.mutate()">
                <template #icon><Icon name="refresh" class="text-2xs" /></template>
            </Button>
        </template>

        <template #strips>
            <NoticeStack :of="[pressNotice, listNotice]" />
        </template>

        <template #detail>
            <RowGroup v-if="isPending" role="status" aria-busy="true">
                <span class="sr-only">{{ t(`view.reading`) }}</span>
                <SkeletonRows :rows="3" description control />
            </RowGroup>

            <div v-else class="flex flex-col gap-4">
                <p v-if="problems.length === 0" :class="ui.emptyState(`py-6`)">{{ watches.length === 0 ? t(`view.nothingWatched`) : t(`view.allClear`) }}</p>
                <RowGroup v-else :label="t(`view.problems`)">
                    <ProblemRow
                        v-for="problem in problems"
                        :key="problem.id"
                        :problem="problem"
                        :now="now"
                        :maintains="maintains"
                        :busy="busy"
                        :open="opened === problem.id"
                        @update:open="(open: boolean) => (opened = open ? problem.id : undefined)"
                        @fix="startFix"
                        @hide="toggleHidden"
                    />
                </RowGroup>

                <RowGroup v-if="hidden.length > 0 && showHidden" :label="t(`view.hidden`)">
                    <ProblemRow
                        v-for="problem in hidden"
                        :key="problem.id"
                        :problem="problem"
                        :now="now"
                        :maintains="maintains"
                        :busy="busy"
                        :open="opened === problem.id"
                        @update:open="(open: boolean) => (opened = open ? problem.id : undefined)"
                        @fix="startFix"
                        @hide="toggleHidden"
                    />
                </RowGroup>
                <Button
                    v-if="hidden.length > 0"
                    class="self-start"
                    :label="showHidden ? t(`view.leaveHidden`) : t(`view.showHidden`, { count: hidden.length })"
                    size="small"
                    tier="quiet"
                    @click="showHidden = !showHidden"
                />

                <RowGroup v-if="watches.length > 0" :label="t(`view.watched`)">
                    <Row v-for="watch in watches" :key="watch.key" :title="watch.name" :description="addressOf(watch)" density="compact">
                        <template #control><StatusBadge :variant="STATES[watch.state]" :label="t(`state.${watch.state}`)" size="sm" /></template>
                    </Row>
                </RowGroup>
            </div>
        </template>
    </SplitView>
</template>
