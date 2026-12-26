<script setup lang="ts">
import {
    type AgentRunBooking,
    type AgentRunChoice,
    appLink,
    Button,
    Icon,
    messageOr,
    Notice,
    type NoticeModel,
    NoticeStack,
    type PickerOption,
    RepoPicker,
    type RepoPickerAll,
    RowGroup,
    SkeletonRows,
    SplitView,
    timeAgo,
    ui,
    useDevice,
    useNow,
} from "@intentic/extension-ui";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { computed, ref } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import ItemRow from "./ItemRow.vue";
import { owedOf } from "./owed";
import { pressingItem, pressNotices, pressScanners, pressWrite, watchPresses } from "./presses";
import PressDialog, { type PendingWrite } from "./PressDialog.vue";
import { mayWrite, unwatched } from "./scanners";
import ScannersNotice from "./ScannersNotice.vue";
import { repoGroupsOf, sectionOf, sectionsOf, telling } from "./sections";
import { fixCardOf, fixRequestOf, useInbox } from "./useInbox";
import type { Item, ItemAction, RepoState } from "./wire";

// The workspace repositories' open issues and pull requests, in the order they owe a decision: what nobody is on, what
// an agent waits on the reader for, reviews asked of them, what is ready to merge, then what needs nobody (agents at
// work, pull requests waiting on their authors or on others). Rows come from the backend's last round of reading the
// forges; this page only presses. Several repositories get a rail; every repository at once is one group each.

const { snapshot, error, isPending, refresh, fix, settle } = useInbox();
const api = host();
const { mobile } = useDevice();
const now = useNow(true, 60_000);
// An agent press's refusal; a write's is its run's (presses.ts).
const pressNotice = ref<NoticeModel | undefined>(undefined);

// Writing on the forge is the maintainer floor, as the backend holds it; below it the page reads and starts agents.
const canWrite = computed(mayWrite);

const repos = computed<readonly RepoState[]>(() => snapshot.value?.repos ?? []);
const items = computed<readonly Item[]>(() => snapshot.value?.items ?? []);

// ---- the repository ---------------------------------------------------------------------------------------------------

// Every repository at once unless the address names one (`?repo=`), picked in the header's corner like every repo-scoped
// view's (RepoPicker): the column beside the rail is the Inbox's, whose place this board is. Replaced not pushed, so Back
// leaves the page; a repository unmapped since falls back to every one.
const owedIn = (held: readonly Item[]): number => held.filter((item) => owedOf(item) !== undefined).length;
const owedWords = (count: number): string | undefined => (count === 0 ? undefined : t(`badge.owed`, { count }, count));
const repoOptions = computed<PickerOption[]>(() =>
    repos.value.map((repo) => ({
        value: repo.repo,
        label: repo.repo,
        icon: repo.host,
        description: owedWords(owedIn(items.value.filter((item) => item.repo === repo.repo))),
        mono: true,
    })),
);
const everyRepo = computed<RepoPickerAll>(() => ({ description: owedWords(owedIn(items.value)) }));
const scopeRepo = computed<string | undefined>({
    get: () => {
        const named = api.route.query()[`repo`];
        return repos.value.some((repo) => repo.repo === named) ? named : undefined;
    },
    set: (value) => api.route.setQuery({ repo: value }),
});
const many = computed(() => repos.value.length > 1);

// ---- the list ---------------------------------------------------------------------------------------------------------

const inView = computed(() => (scopeRepo.value === undefined ? items.value : items.value.filter((item) => item.repo === scopeRepo.value)));
// Every repository at once, and more than one: a group each, the one owing most first. Otherwise the sections.
const byRepo = computed(() => many.value && scopeRepo.value === undefined);
const groups = computed(() =>
    byRepo.value
        ? repoGroupsOf(
              inView.value,
              repos.value.map((repo) => repo.repo),
          ).map((group) => ({ key: group.repo, label: group.repo, items: group.items }))
        : sectionsOf(inView.value).map((section) => ({ key: section.id, label: t(`section.${section.id}`), items: section.items })),
);
const allClear = computed(() => inView.value.every((item) => owedOf(item) === undefined));

// One row open at a time, an accordion rather than a stack of open evidence. The Inbox's row opens its item here
// (`?item=`), so a link lands on the row with what was written on it, and the address says which is open, so the way back
// to the board opens it again.
const opened = computed<string | undefined>({
    get: () => api.route.query()[`item`],
    set: (item) => api.route.setQuery({ item }),
});

// When the forges were last read: the oldest repository's round, since that is how stale the page could be.
const readWords = computed(() => {
    const times = repos.value.map((repo) => repo.polledAt);
    if (times.length === 0) {
        return undefined;
    }
    const oldest = times.some((time) => time === undefined) ? undefined : Math.min(...times.filter((time) => time !== undefined));
    return oldest === undefined ? t(`view.neverRead`) : t(`view.readAt`, { when: timeAgo(oldest, { now: now.value }) });
});

const listNotice = computed<NoticeModel | undefined>(() => (error.value === undefined ? undefined : { tone: `danger`, title: t(`view.couldNotRead`), detail: error.value }));

// What a repository could not read on its last round, and where more are open than one read lists.
const problems = computed(() =>
    repos.value.flatMap((repo) => [
        ...(repo.problem === undefined ? [] : [{ key: `${repo.repo}:problem`, tone: `warning` as const, text: t(`view.problem`, { repo: repo.repo, message: repo.problem }) }]),
        ...(repo.alertsProblem === undefined ? [] : [{ key: `${repo.repo}:alerts`, tone: `info` as const, text: t(`view.alertsProblem`, { repo: repo.repo, message: repo.alertsProblem }) }]),
        ...(repo.truncated ? [{ key: `${repo.repo}:truncated`, tone: `info` as const, text: t(`view.truncated`, { repo: repo.repo }) }] : []),
    ]),
);

// The repositories in view whose dependencies GitHub does not watch, asked about once between them.
const unscanned = computed(() => unwatched(repos.value).filter((repo) => scopeRepo.value === undefined || repo.repo === scopeRepo.value));

// ---- presses ----------------------------------------------------------------------------------------------------------

// The item a press is under way on: an agent being started from here, or a write on the forge, which the window's ledger
// holds whether or not this view is open; what a write ends with is said here while it is (presses.ts).
const launching = ref<string | undefined>(undefined);
const busy = computed(() => launching.value ?? pressingItem());
watchPresses();
const notices = computed(() => [pressNotice.value, ...pressNotices(), listNotice.value]);

// The press opens the agents board at once (`chat.launchAgent`): a card stands in for the agent while the backend
// writes the brief and the sandbox starts the turn, and a refusal is said on that card.
const startAgent = async (item: Item, pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined): Promise<void> => {
    launching.value = item.id;
    try {
        const request = fixRequestOf(pick, api.models.agentRun(`forge-fix`), resume, booking);
        await api.chat.launchAgent(fixCardOf(item), () => fix.mutateAsync({ item, request }));
    } catch (failure) {
        pressNotice.value = { tone: `danger`, title: t(`view.pressFailed`), detail: messageOr(failure, ``) };
    } finally {
        launching.value = undefined;
    }
};

// A write waits on its confirmation; a close an issue's pushed fix asks for opens with the commit named.
const pending = ref<PendingWrite | undefined>(undefined);
const ask = (item: Item, verb: Exclude<ItemAction, `fix`>): void => {
    const fixed = item.fixedBy;
    pending.value = verb === `close` && fixed?.pushed === true ? { item, verb, prefill: t(`press.close.fixedIn`, { sha: fixed.sha.slice(0, 12) }) } : { item, verb };
};
// Confirmed, the write is the window's: the dialog goes at once, the row holds its press while it runs, and how it ended
// is said here, or as a receipt once the view has gone.
const confirm = (body: string): void => {
    const asked = pending.value;
    if (asked === undefined) {
        return;
    }
    pending.value = undefined;
    pressNotice.value = undefined;
    void pressWrite(asked.item, asked.verb, body, settle);
};

const connectPage = api.links.capabilities(`github`);
const connectLink = computed(() => appLink(api.href(connectPage), () => api.navigate(connectPage)));
</script>

<template>
    <SplitView :title="t(`title`)" scroll="page" :scroll-key="scopeRepo">
        <template #actions>
            <RepoPicker v-if="many" v-model="scopeRepo" :repos="repoOptions" :all="everyRepo" memory="forge-inbox.repo" />
            <span v-if="!mobile && readWords" class="text-xs text-muted tabular-nums">{{ readWords }}</span>
            <Button v-if="!mobile && repos.length > 0" :label="t(`view.refresh`)" size="small" tier="quiet" :loading="refresh.isPending.value" @click="refresh.mutate()">
                <template #icon><Icon name="refresh" class="text-2xs" /></template>
            </Button>
        </template>

        <template #strips>
            <NoticeStack :of="notices" />
            <Notice v-for="problem in problems" :key="problem.key" :tone="problem.tone">{{ problem.text }}</Notice>
            <ScannersNotice v-if="unscanned.length > 0" :repos="unscanned" :busy="busy !== undefined" @press="(verb, names) => pressScanners(verb, names, settle)" />
        </template>

        <template #detail>
            <RowGroup v-if="isPending" role="status" aria-busy="true">
                <span class="sr-only">{{ t(`view.reading`) }}</span>
                <SkeletonRows :rows="3" description control />
            </RowGroup>

            <div v-else-if="repos.length === 0" :class="ui.emptyState(`flex flex-col items-center gap-3 py-8`)">
                <p>{{ t(`view.noRepos`) }}</p>
                <Button as="a" v-bind="connectLink" size="small" tier="accent">{{ t(`view.connect`) }}</Button>
            </div>

            <div v-else class="flex flex-col gap-4">
                <p v-if="allClear" :class="ui.emptyState(`py-6`)">{{ inView.length === 0 ? t(`view.nothingOpen`) : t(`view.allClear`) }}</p>
                <RowGroup v-for="group in groups" :key="group.key" :label="group.label">
                    <ItemRow
                        v-for="item in group.items"
                        :key="item.id"
                        :item="item"
                        :section="sectionOf(item)"
                        :now="now"
                        :labels="telling(item, inView)"
                        :can-write="canWrite"
                        :busy="busy"
                        :open="opened === item.id"
                        @update:open="(open: boolean) => (opened = open ? item.id : undefined)"
                        @fix="startAgent"
                        @write="ask"
                    />
                </RowGroup>
                <!-- A phone's head has room for the repository alone: when the forges were read, and reading them now, end the list. -->
                <div v-if="mobile" class="flex flex-wrap items-center justify-center gap-x-2 text-xs text-muted tabular-nums">
                    <span v-if="readWords">{{ readWords }}</span>
                    <Button :label="t(`view.refresh`)" size="small" tier="quiet" :loading="refresh.isPending.value" @click="refresh.mutate()">
                        <template #icon><Icon name="refresh" class="text-2xs" /></template>
                    </Button>
                </div>
            </div>

            <PressDialog :pending="pending" @cancel="pending = undefined" @confirm="confirm" />
        </template>
    </SplitView>
</template>
