<script setup lang="ts">
import { type ActionApprovalSummary, type ApprovalSummary, beingFixed, blockedGroups, type HookRequest, type PostApprovalSummary, postLength, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import {
    type AgentRunBooking,
    type AgentRunChoice,
    appLink,
    Await,
    Button,
    ConfirmDialog,
    DisclosureRow,
    formatCount,
    type IconName,
    Notice,
    type NoticeModel,
    NoticeStack,
    Row,
    RowGroup,
    RowNote,
    Section,
    SplitView,
    timeAgo,
    ui,
    useAsyncAction,
    useNow,
} from "@intentic/extension-ui";
import { computed, onMounted, ref } from "vue";
import { boardOf, goesOutSoon, movementOf, startsItself } from "./board/queue";
import BlockedCard from "./cards/BlockedCard.vue";
import HooksCard from "./cards/HooksCard.vue";
import ItemCard from "./cards/ItemCard.vue";
import WakeCard from "./cards/WakeCard.vue";
import ApprovalMark from "./rows/ApprovalMark.vue";
import DoneRow from "./rows/DoneRow.vue";
import KindMark from "./rows/KindMark.vue";
import MendingRow from "./rows/MendingRow.vue";
import { markBox } from "./rows/markBox";
import MovingRow from "./rows/MovingRow.vue";
import WakeRow from "./rows/WakeRow.vue";
import ApprovalRail, { type ApprovalScope } from "./ApprovalRail.vue";
import { approvalsAttention } from "./extension";
import HookSetBody from "./HookSetBody.vue";
import { hookSetName } from "./hookSet.js";
import { host } from "./host";
import { countdownWords, limitOf, outOf, postAct, type PostSize, postsATitle } from "./postText";
import PostText from "./PostText.vue";
import RejectDialog from "./RejectDialog.vue";
import { approveWithPasskey, passkeyCosignOf } from "./passkeyApprove";
import { BULK, headlineOf as headline, startBulk } from "./writes/bulkRun";
import { useApprovals } from "./useApprovals";
import { useHeldWakes, waitingOf } from "./useHeldWakes";
import { useHookRequests, waitingHooksOf } from "./useHookRequests";
import { usePlatformCatalog } from "./usePlatformCatalog";
import { usePostEdit } from "./writes/usePostEdit";
import { t } from "./i18n.js";

// Where an empty queue points: everything else waiting on the reader, on the Asks page (2.82.0), else the Agents board.
const asksHere = host().asks !== undefined;
const elsewhere = asksHere ? host().links.extension(`asks`) : host().links.agents();
const elsewhereLink = appLink(host().href(elsewhere), () => host().navigate(elsewhere));
// The posts & actions board (each waiting one also an ask on Asks): the agent proposes, only the owner's click makes it
// real. Approving starts a 10-second hold with a live countdown and a way to call it back. Three sections, for the three
// things a reader comes to ask (board/queue.ts): what waits on them, a card each with its answer at the foot; what is on its
// way, and what was done, a line each that opens to the whole of it.

const { approvals, invalid, limits, fixes, madeIn, loaded, save, remove, fix, reread } = useApprovals();
const { held, unreadable: unreadableWakes, error: heldError, approve: approveWake, reject: rejectWake } = useHeldWakes();
const { hookSets, ledgerUnreadable, error: hooksError, approve: approveHooks, dismiss: dismissHooks } = useHookRequests();
// The list queries know they failed and nothing else; this page knows what the user came for. A queue that never
// answered says so in its own place; up here, only one whose last answer still stands.
const listNoticeOf = (detail: string): NoticeModel => ({ tone: `danger`, title: t(`approvalsView.couldntReadApprovals`), detail });
const listNotice = computed(() =>
    loaded.value.state === `ready` && loaded.value.refreshError !== undefined ? listNoticeOf(loaded.value.refreshError) : undefined,
);
const heldNotice = computed<NoticeModel | undefined>(() =>
    heldError.value === undefined ? undefined : { tone: `danger`, title: t(`approvalsView.couldntReadHeldAutomations`), detail: heldError.value },
);
const hooksNotice = computed<NoticeModel | undefined>(() => {
    if (hooksError.value !== undefined) {
        return { tone: `danger`, title: t(`approvalsView.couldntReadHooks`), detail: hooksError.value };
    }
    // The record of approvals could not be read, so no settings hook runs anywhere until one is approved again.
    return ledgerUnreadable.value ? { tone: `danger`, title: t(`approvalsView.hookLedgerUnreadable`) } : undefined;
});
// Below maintainer, the queue is read-only (the daemon floors the mutation too); a viewer can still watch.
const canShip = computed(() => tierAtLeast(host().sandbox.role(), `maintainer`));
const { notice: actionError, run } = useAsyncAction();

const isPost = (item: ApprovalSummary): item is PostApprovalSummary => item.kind === `post`;
const isAction = (item: ApprovalSummary): item is ActionApprovalSummary => item.kind === `action`;

// Platform display data from the enabled extensions' catalogs; falls back to a monogram if none is installed.
const platformCatalog = usePlatformCatalog();
// Keyed by platform id directly, since the rail's own rows are platforms with no post to read an id off. Capitalised
// here, not in CSS, since the same string is also a Picker option and a tooltip.
const nameOfPlatform = (platform: string): string =>
    platformCatalog.value.get(platform)?.name ?? `${platform.charAt(0).toUpperCase()}${platform.slice(1)}`;
const logoOfPlatform = (platform: string): string | undefined => platformCatalog.value.get(platform)?.logo;
// A post's platform by name; an action has none, and nothing reads this for one.
const platformOf = (item: ApprovalSummary): string => (isPost(item) ? nameOfPlatform(item.platform) : ``);
const logoOf = (item: ApprovalSummary): string | undefined => (isPost(item) ? logoOfPlatform(item.platform) : undefined);
// What a yes does, as its card's title.
const actOf = (item: ApprovalSummary): string => (isPost(item) ? postAct(nameOfPlatform(item.platform), item.target) : item.summary);
// The line under a settled row's name: where a post goes, and as whom either kind acts. None for an action naming nobody.
const placeOf = (item: ApprovalSummary): string | undefined => {
    const parts = [isPost(item) ? actOf(item) : undefined, item.actsAs === undefined ? undefined : `${t(`approvalMeta.as`)} ${item.actsAs}`].filter((part) => part !== undefined);
    return parts.length === 0 ? undefined : parts.join(` · `);
};

// Rows are the slices the queue actually holds, not ones it merely could: an empty slice has no way back. Platforms
// sort alphabetically; actions and automations sort last.
const ACTIONS_SCOPE = `actions`;
const AUTOMATIONS_SCOPE = `automations`;
const HOOKS_SCOPE = `hooks`;
const scopeOf = (key: string, label: string, subset: readonly ApprovalSummary[], mark: { logo?: string; icon?: IconName }): ApprovalScope => ({
    key,
    label,
    ...mark,
    total: subset.length,
    // What one thing stopped is one thing to clear, counted as the one card it is drawn as.
    waiting: subset.filter((item) => item.status === `proposed`).length + blockedGroups(subset).length,
    failed: subset.filter((item) => item.status === `failed` && !beingFixed(item, fixes.value)).length,
});
// The held wakes counted into the same shape: every one is a row, and the ones with no deadline are waiting.
const wakesScope = computed<ApprovalScope>(() => ({
    key: AUTOMATIONS_SCOPE,
    label: t(`approvalsView.automations`),
    icon: `clock`,
    total: held.value.length,
    waiting: waitingOf(held.value).length,
    failed: 0,
}));
// Hook sets the same way; a dismissed one stays listed, kept off on purpose, and is waiting on nobody.
const hooksScope = computed<ApprovalScope>(() => ({
    key: HOOKS_SCOPE,
    label: t(`approvalsView.hooksAndServers`),
    icon: `shield`,
    total: hookSets.value.length,
    waiting: waitingHooksOf({ requests: hookSets.value }).length,
    failed: 0,
}));
const allScope = computed<ApprovalScope>(() => {
    const own = scopeOf(``, t(`approvalsView.allApprovals`), approvals.value, { icon: `check-square` });
    return {
        ...own,
        total: own.total + wakesScope.value.total + hooksScope.value.total,
        waiting: own.waiting + wakesScope.value.waiting + hooksScope.value.waiting,
    };
});
const scopes = computed<ApprovalScope[]>(() => {
    const posts = approvals.value.filter(isPost);
    const platforms = [...new Set(posts.map((post) => post.platform))]
        .map((platform) =>
            scopeOf(
                platform,
                nameOfPlatform(platform),
                posts.filter((post) => post.platform === platform),
                { logo: logoOfPlatform(platform) },
            ),
        )
        .toSorted((left, right) => left.label.localeCompare(right.label));
    const actions = approvals.value.filter(isAction);
    return [
        ...platforms,
        ...(actions.length === 0 ? [] : [scopeOf(ACTIONS_SCOPE, t(`approvalsView.actions`), actions, { icon: `bolt` })]),
        ...(held.value.length === 0 ? [] : [wakesScope.value]),
        ...(hookSets.value.length === 0 ? [] : [hooksScope.value]),
    ];
});

// Replaced not pushed (Back leaves the page); falls back to all when the linked slice is gone.
const scope = computed<string>({
    get: () => host().route.query()[`scope`] ?? ``,
    set: (value) => host().route.setQuery({ scope: value === `` ? undefined : value }),
});
const activeScope = computed<ApprovalScope>(() => scopes.value.find((entry) => entry.key === scope.value) ?? allScope.value);
const railScope = computed<string>({ get: () => activeScope.value.key, set: (value) => (scope.value = value) });

// What the sections below are built from; the countdown strip reads the whole queue instead (`holding`).
const inScope = (item: ApprovalSummary, key: string): boolean => {
    if (key === ``) {
        return true;
    }
    if (key === ACTIONS_SCOPE) {
        return isAction(item);
    }
    return key !== AUTOMATIONS_SCOPE && key !== HOOKS_SCOPE && isPost(item) && item.platform === key;
};
const visible = computed<ApprovalSummary[]>(() => approvals.value.filter((item) => inScope(item, activeScope.value.key)));
// The held wakes are shown on the whole queue and on their own slice, never inside a platform's.
const heldVisible = computed<AutomationApproval[]>(() =>
    activeScope.value.key === `` || activeScope.value.key === AUTOMATIONS_SCOPE ? held.value : [],
);
// Hook sets likewise: on the whole queue and on their own slice.
const hooksVisible = computed<HookRequest[]>(() => (activeScope.value.key === `` || activeScope.value.key === HOOKS_SCOPE ? hookSets.value : []));

// Ticks only while something is approved or running, off the whole queue (the strip it drives isn't scoped to a slice).
// Not keyed on "is anything counting down": that depends on `now` itself.
const now = useNow(
    () => approvals.value.some((item) => item.status === `approved` || item.status === `running`) || held.value.some(startsItself),
);

const board = computed(() => boardOf(visible.value, approvals.value, now.value, fixes.value));
const blocked = computed(() => blockedGroups(visible.value));
// What failed and is being put right, each with the agent on it.
const mending = computed(() =>
    board.value.mending.flatMap((item) => {
        const on = fixes.value?.[item.id];
        return on === undefined ? [] : [{ item, on }];
    }),
);
const wakesAsking = computed(() => heldVisible.value.filter((wake) => !startsItself(wake)));
const wakesStarting = computed(() => heldVisible.value.filter(startsItself));
const hooksAsking = computed(() => hooksVisible.value.filter((request) => request.dismissed !== true));
const hooksOff = computed(() => hooksVisible.value.filter((request) => request.dismissed === true));

const anyWaiting = computed(
    () => blocked.value.length + board.value.failed.length + board.value.proposed.length + hooksAsking.value.length + wakesAsking.value.length > 0,
);

// History grows for good, and what a reader looks back at is the last of it.
const RECENT = 10;
const olderShown = ref(false);
const history = computed(() => (olderShown.value ? board.value.done : board.value.done.slice(0, RECENT)));
const older = computed(() => board.value.done.length - RECENT);

// One row open at a time, so a report read is not followed by three more left open above it.
const opened = ref<string | undefined>(undefined);
const setOpened = (id: string, open: boolean): void => {
    opened.value = open ? id : undefined;
};

// What an approved item waits behind, whose turn it takes once that is done or cleared; its date says nothing until then.
const behind = (item: ApprovalSummary): ApprovalSummary | undefined => waitsBehind(item, approvals.value);

// Everything counting down, across every slice; the top strip must never be hidden by a filter.
const holding = computed(() =>
    approvals.value
        .filter((item) => goesOutSoon(item, now.value) && behind(item) === undefined)
        .toSorted((left, right) => (left.scheduledAt ?? 0) - (right.scheduledAt ?? 0)),
);

const isEmpty = computed(() => approvals.value.length === 0 && invalid.value.length === 0 && held.value.length === 0 && hookSets.value.length === 0);
// One slice holds what the whole queue does, so there is nothing to choose between.
const sliced = computed(() => loaded.value.state === `waiting` || scopes.value.length > 1);

// What this queue owes a person is module state a background poll owns, so it survives with nothing mounted to correct
// it: a reader who opens the queue and finds it empty would otherwise keep the badge that sent them here. Opening the page is the one moment both readings are on screen at once, so it is where they are made to agree.
onMounted(() => approvalsAttention.refresh());

// Release runs the wake now; drop means never. Both report through the same error strip as the rest of the queue.
const releaseWake = (wake: AutomationApproval): Promise<void> =>
    run(async () => {
        await approveWake.mutateAsync(wake.id);
    }, t(`approvalsView.couldntStartAutomation`));
const dropWake = (wake: AutomationApproval): Promise<void> =>
    run(async () => {
        await rejectWake.mutateAsync(wake.id);
    }, t(`approvalsView.couldntDropHeldAutomation`));

// A yes pins this exact set from the next turn on; dismissing keeps it off without asking again. Each re-reads the asks,
// which nothing on /work announces for these.
const letHooksRun = (request: HookRequest): Promise<void> =>
    run(async () => {
        await approveHooks.mutateAsync(request.digest);
        approvalsAttention.refresh();
    }, t(`approvalsView.couldntApproveHooks`));
const keepHooksOff = (request: HookRequest): Promise<void> =>
    run(async () => {
        await dismissHooks.mutateAsync(request.digest);
        approvalsAttention.refresh();
    }, t(`approvalsView.couldntDismissHooks`));

// Reject destroys a file and Approve-all commits the whole queue; each holds the thing it is asking about.
const rejecting = ref<ApprovalSummary | undefined>(undefined);
const approvingAll = ref(false);

// Approve, retry, put-back and reschedule are all a re-post of the whole item with one field changed (upsert by id).
const patch = <T extends ApprovalSummary>(item: T, changes: Partial<T>): Promise<void> =>
    run(async () => {
        await save.mutateAsync({ ...item, ...changes });
    }, t(`approvalsView.couldntUpdateIt`));

// One post editable at a time, saved as typed (writes/usePostEdit.ts): a second open field is a second thing to track, and the
// row shouldn't need a Save button. The words and their write are the window's, so leaving the page loses neither.
const edit = usePostEdit(reread);

// Flushes pending keystrokes before acting, so approving right after a fix doesn't publish the pre-edit text; words the
// daemon refused stop it, said beside them (`edit.refusal`).
const settled = (act: () => Promise<unknown>): Promise<void> =>
    run(async () => {
        if (await edit.flush()) {
            await act();
        }
    }, t(`approvalsView.couldntUpdateIt`));

// (2026-11-28) A passkey's yes, its assertion posted with it (passkeyApprove.ts); the only one an item requiring it gets.
const approveByPasskey = (item: ApprovalSummary): Promise<void> =>
    settled(() => approveWithPasskey(item, async (upsert) => void (await save.mutateAsync(upsert))));
const approve = (item: ApprovalSummary): Promise<void> =>
    passkeyCosignOf(item) === `required` ? approveByPasskey(item) : settled(() => save.mutateAsync({ ...item, status: `approved` }));

// Approve-all skips an item that requires a passkey, which waits for its own press, and a post too long to be approved.
const approvableAll = computed(() => board.value.proposed.filter((item) => passkeyCosignOf(item) !== `required` && lengthOf(item)?.refused !== true));

// The two bulk presses are one run of the window's ledger (writes/bulkRun.ts), not a loop in this page: they go on, and say how
// they ended, after the reader has gone. Each takes a snapshot, since every write moves a row out of the list it came from.
const bulk = host().operations.use(BULK());
const bulkNotice = computed<NoticeModel | undefined>(() => {
    const failure = bulk.failure.value;
    return failure === undefined ? undefined : { tone: `danger`, title: failure.title, detail: failure.detail };
});
const approveAll = (): void => {
    approvingAll.value = false;
    void startBulk(`approve`, approvableAll.value, reread);
};

// An agent on what stopped a failed one: its card then goes from what waits on the reader to what is on its way, here, so the
// press needs no other page to answer it. A booked run carries the model it is booked on.
const startFix = (item: ApprovalSummary, pick: AgentRunChoice | undefined, mode: FixResume | undefined, booking: AgentRunBooking | undefined): Promise<void> => {
    const standing = host().models.agentRun(FIX_JOB);
    const named = pick ?? (booking !== undefined && standing.model !== `` ? standing : undefined);
    return run(async () => {
        await fix.mutateAsync({ id: item.id, mode, pick: named === undefined ? undefined : runPickOf(named), ...booking });
    }, t(`failure.couldntFix`));
};

const reject = (item: ApprovalSummary): Promise<void> => {
    rejecting.value = undefined;
    return run(async () => {
        await remove.mutateAsync(item.id);
    }, t(`approvalsView.couldntRemoveIt`));
};

// A press on a post's words makes them typeable where they are (PostText.vue); leaving them writes the last of them.
const openEdit = (post: PostApprovalSummary): Promise<void> => run(() => edit.open(post), t(`approvalsView.couldntSaveChanges`));
const closeEdit = (): Promise<void> => run(() => edit.close(), t(`approvalsView.couldntSaveChanges`));

// Clears `scheduledAt` along with the status: it's a deadline the daemon wrote, and re-approving a held item without
// clearing it would fire instantly, with no second hold to stop it.
const holdBack = (item: ApprovalSummary): Promise<void> => patch(item, { status: `proposed`, scheduledAt: undefined });

const holdBackAll = (): void => void startBulk(`hold`, holding.value, reread);
// Skips the rest of the mis-click hold: dated now, which re-arms the executor on the spot.
const goNow = (item: ApprovalSummary): Promise<void> => patch(item, { scheduledAt: Date.now() });

// One line at the top covers the case where the eye has moved on from the row itself. `info`, not `warning`: nothing's
// wrong. A fixed `key` keeps each tick as one notice, not a new one per second.
const goingAheadNotice = computed<NoticeModel | undefined>(() => {
    const soonest = holding.value[0];
    if (!canShip.value || soonest === undefined) {
        return undefined;
    }
    const count = holding.value.length;
    const msLeft = (soonest.scheduledAt ?? 0) - now.value;
    const when = msLeft <= 0 ? countdownWords(msLeft) : t(`approvalsView.inWhen`, { when: countdownWords(msLeft) });
    return {
        tone: `info`,
        title:
            count === 1
                ? t(`approvalsView.goesAheadOne`, { item: headline(soonest), when })
                : t(`approvalsView.goAheadMany`, { count, when }, count),
        action: bulk.busy.value ? undefined : { label: count === 1 ? t(`approvalsView.holdItBack`) : t(`approvalsView.holdThemBack`), run: holdBackAll },
        key: `approvals-going-ahead`,
    };
});


// Post length against the platform's limit: going over doesn't make a worse post, it makes no post. Said while the words are
// being written and once they come near the limit; a short post's count answers nothing anyone asked. Read off the live
// field while editing (writes/usePostEdit.ts), so the number tracks each keystroke.
const NEAR_LIMIT = 0.9;
const lengthOf = (item: ApprovalSummary): PostSize | undefined => {
    if (!isPost(item)) {
        return undefined;
    }
    // Held to by the daemon, which refuses a yes past it, or only the card's word, which the board warns of.
    const bound = limits.value[item.id];
    const limit = bound?.limit ?? limitOf(item.platform, platformCatalog.value);
    const count = postLength(edit.liveContent(item), bound?.count);
    if (limit === undefined) {
        return edit.isEditing(item) ? { words: t(`approvalsView.characters`, { count: formatCount(count) }, count), over: false } : undefined;
    }
    const length = outOf(count, limit);
    if (count > limit) {
        return { words: t(`approvalsView.tooLong`, { length }), over: true, refused: bound !== undefined, account: bound?.account };
    }
    return edit.isEditing(item) || count >= limit * NEAR_LIMIT ? { words: length, over: false } : undefined;
};

// The agent's own note on a post, held in `title` wherever the platform doesn't publish one (postText.ts).
const noteOf = (item: ApprovalSummary): string | undefined => (isPost(item) && !postsATitle(item.platform, item.target) ? item.title : undefined);
</script>

<template>
    <!-- `scroll="page"`: a queue is a feed, and rows are tall, so a clamped pane hid most of them behind an inner scrollbar. -->
    <SplitView :title="t(`approvalsView.approvals`)" scroll="page" :scroll-key="railScope">
        <!-- Whole-page banners: the countdown speaks for every slice, and an unparsed file has no slice to belong to. -->
        <template #strips>
            <NoticeStack :of="[actionError, edit.refusal.value, bulkNotice, listNotice, heldNotice, hooksNotice, goingAheadNotice]" />
            <Notice v-if="invalid.length > 0" tone="warning">
                {{ t(`approvalsView.invalidFiles`, { count: invalid.length }, invalid.length) }}
                <span class="font-mono">{{ invalid.join(", ") }}</span>
            </Notice>
            <!-- A held wake the sandbox cannot read never runs; said, so it is not mistaken for one that was never held. -->
            <Notice v-if="unreadableWakes.length > 0" tone="warning">
                {{ t(`approvalsView.unreadableHeldWakes`, { count: unreadableWakes.length }, unreadableWakes.length) }}
                <span class="font-mono">{{ unreadableWakes.join(", ") }}</span>
            </Notice>
        </template>

        <!-- The rail narrows rather than selects, so it folds above the queue on a phone instead of covering it. Drawn while
             the queue is read too, its rows as placeholders: a queue someone opens usually holds something, and the rail
             arriving with it moved the title and the whole column sideways. -->
        <template v-if="sliced" #rail>
            <ApprovalRail v-model="railScope" :all="allScope" :scopes="scopes" :reading="loaded.state === `waiting`" />
        </template>

        <template #detail>
            <!-- Skeleton rows distinguish loading from an empty approvals queue: the queue (or its empty note) as it last
                 looked here, hand-drawn rows until it has been seen once. -->
            <Await :of="loaded" imprint="approvals.queue" :label="t(`approvalsView.readingApprovalsQueue`)">
                <!-- Two cards as they draw: the mark, the title over its facts, what is read, and the answer at the foot. -->
                <template #fallback>
                    <Section role="status" aria-busy="true" class="px-1">
                        <template #label><span class="skeleton block h-2.5 w-24" aria-hidden="true" /></template>
                        <span class="sr-only">{{ t(`approvalsView.readingApprovalsQueue`) }}</span>
                        <div class="-mx-1 flex flex-col gap-3" aria-hidden="true">
                            <RowGroup v-for="card in 2" :key="card" density="comfortable">
                                <Row indent>
                                    <template #lead="{ mark }"><span class="skeleton block shrink-0 rounded-md" :style="markBox(mark)" /></template>
                                    <template #title><span class="flex min-h-lh items-center"><span class="skeleton block h-3.5 w-64 max-w-full" /></span></template>
                                    <template #description><span class="flex min-h-lh items-center"><span class="skeleton block h-2.5 w-36" /></span></template>
                                    <template #below>
                                        <div class="flex flex-col gap-4 pt-1 pb-1">
                                            <div class="flex max-w-read flex-col gap-2.5">
                                                <span class="skeleton block h-3.5 w-full" />
                                                <span class="skeleton block h-3.5" :class="card === 1 ? `w-3/4` : `w-11/12`" />
                                                <span class="skeleton block h-3.5" :class="card === 1 ? `w-1/2` : `w-1/3`" />
                                            </div>
                                            <div class="flex items-center justify-between gap-4">
                                                <span class="skeleton block h-2.5 w-28" />
                                                <span class="flex gap-2"><span class="skeleton block h-7 w-16" /><span class="skeleton block h-7 w-24" /></span>
                                            </div>
                                        </div>
                                    </template>
                                </Row>
                            </RowGroup>
                        </div>
                    </Section>
                </template>
                <template #failed="{ error, retry }"><Notice :of="listNoticeOf(error)" :retry /></template>

                <!-- Nothing at all: a reader arriving deliberately is owed why, and the way to everything else waiting on them. -->
                <div v-if="isEmpty" :class="ui.emptyState(`flex flex-col items-center gap-3 py-8`)">
                    <div class="flex max-w-md flex-col gap-1.5">
                        <p class="text-base font-semibold text-content">{{ t(`approvalsView.nothingWaiting`) }}</p>
                        <p>{{ t(`approvalsView.nothingWaitingLine`) }}</p>
                    </div>
                    <a v-bind="elsewhereLink" :class="ui.textButton()">{{ asksHere ? t(`approvalsView.seeEverythingWaiting`) : t(`approvalsView.seeWhatAgentsWaitOn`) }}</a>
                </div>

                <div v-else class="flex flex-col gap-8">
                    <!-- What stands still first, then what broke, then what was never tried: each is worse to leave than the next. -->
                    <!-- In by what a list's heading is, and the cards back out, so the page's headings stand in one column. -->
                    <Section v-if="anyWaiting" :label="canShip ? t(`approvalsView.waitingOnYou`) : t(`approvalsView.waitingForAnswer`)" class="px-1">
                        <template v-if="canShip && approvableAll.length > 1" #actions>
                            <Button
                                :label="t(`approvalsView.approveAll`, { count: approvableAll.length })"
                                size="small"
                                tier="boring"
                                :disabled="save.isPending.value || bulk.busy.value"
                                @click="approvingAll = true"
                            />
                        </template>
                        <div class="-mx-1 flex flex-col gap-3">
                            <!-- Continue is a yes to all one thing stopped, since the queue starts none of it while another is held. -->
                            <BlockedCard
                                v-for="group in blocked"
                                :key="group[0].id"
                                :group="group"
                                :title-of="actOf"
                                :platform-of="platformOf"
                                :logo-of="logoOf"
                                :maker="madeIn[group[0].id]"
                                :can-ship="canShip"
                                :busy="bulk.busy.value"
                                @continue="startBulk(`approve`, group, reread)"
                                @reject="(item) => (rejecting = item)"
                            />
                            <ItemCard
                                v-for="item in [...board.failed, ...board.proposed]"
                                :key="item.id"
                                :item="item"
                                :title="actOf(item)"
                                :platform="platformOf(item)"
                                :logo="logoOf(item)"
                                :maker="madeIn[item.id]"
                                :can-ship="canShip"
                                :disabled="save.isPending.value"
                                :length="lengthOf(item)"
                                :note="noteOf(item)"
                                :fix="fixes?.[item.id]"
                                :mendable="fixes !== undefined"
                                :mending="fix.isPending.value && fix.variables.value?.id === item.id"
                                @approve="approve(item)"
                                @passkey="approveByPasskey(item)"
                                @reject="rejecting = item"
                                @reschedule="(at) => patch(item, { scheduledAt: at })"
                                @fix="(pick, mode, booking) => startFix(item, pick, mode, booking)"
                            >
                                <!-- Read and written in the same column and measure (PostText.vue). -->
                                <template v-if="isPost(item)" #words>
                                    <PostText
                                        v-model:content="edit.content.value"
                                        v-model:title="edit.title.value"
                                        :post="item"
                                        :label="headline(item)"
                                        :writable="canShip"
                                        :writing="edit.isEditing(item)"
                                        @open="openEdit(item)"
                                        @close="closeEdit"
                                        @touch="edit.touch()"
                                    />
                                </template>
                            </ItemCard>
                            <!-- Found by a turn, not proposed by one: until the owner says yes to this exact set, turns run with every hook off. -->
                            <HooksCard
                                v-for="request in hooksAsking"
                                :key="request.digest"
                                :request="request"
                                :can-ship="canShip"
                                :dismissing="dismissHooks.isPending.value"
                                :approving="approveHooks.isPending.value"
                                @dismiss="keepHooksOff(request)"
                                @approve="letHooksRun(request)"
                            />
                            <WakeCard
                                v-for="wake in wakesAsking"
                                :key="wake.id"
                                :wake="wake"
                                :can-ship="canShip"
                                :dropping="rejectWake.isPending.value"
                                :starting="approveWake.isPending.value"
                                @drop="dropWake(wake)"
                                @release="releaseWake(wake)"
                            />
                        </div>
                    </Section>

                    <!-- Decided, and still to happen: when, and the way to stop it. -->
                    <RowGroup v-if="board.moving.length + mending.length + wakesStarting.length > 0" :label="t(`approvalsView.onItsWay`)">
                        <WakeRow
                            v-for="wake in wakesStarting"
                            :key="wake.id"
                            :wake="wake"
                            :now="now"
                            :can-ship="canShip"
                            :dropping="rejectWake.isPending.value"
                            :starting="approveWake.isPending.value"
                            :open="opened === wake.id"
                            @update:open="(open) => setOpened(wake.id, open)"
                            @drop="dropWake(wake)"
                            @release="releaseWake(wake)"
                        />
                        <MovingRow
                            v-for="item in board.moving"
                            :key="item.id"
                            :item="item"
                            :movement="movementOf(item, approvals, now)"
                            :behind-blocked="behind(item)?.status === `blocked`"
                            :place="placeOf(item)"
                            :platform="platformOf(item)"
                            :logo="logoOf(item)"
                            :maker="madeIn[item.id]"
                            :now="now"
                            :can-ship="canShip"
                            :disabled="save.isPending.value"
                            :open="opened === item.id"
                            @update:open="(open) => setOpened(item.id, open)"
                            @hold="holdBack(item)"
                            @now="goNow(item)"
                            @reschedule="(at) => patch(item, { scheduledAt: at })"
                            @reject="rejecting = item"
                        />
                        <MendingRow
                            v-for="{ item, on } in mending"
                            :key="item.id"
                            :item="item"
                            :fix="on"
                            :platform="platformOf(item)"
                            :logo="logoOf(item)"
                            :maker="madeIn[item.id]"
                            :can-ship="canShip"
                            :open="opened === item.id"
                            @update:open="(open) => setOpened(item.id, open)"
                            @reject="rejecting = item"
                        />
                    </RowGroup>

                    <RowGroup v-if="board.done.length > 0" :label="t(`approvalsView.done`)">
                        <DoneRow
                            v-for="item in history"
                            :key="item.id"
                            :item="item"
                            :place="placeOf(item)"
                            :platform="platformOf(item)"
                            :logo="logoOf(item)"
                            :maker="madeIn[item.id]"
                            :now="now"
                            :can-ship="canShip"
                            :open="opened === item.id"
                            @update:open="(open) => setOpened(item.id, open)"
                            @remove="rejecting = item"
                        />
                        <RowNote v-if="older > 0 && !olderShown" variant="action" icon="chevron-down" :label="t(`approvalsView.showOlder`, { count: older })" @click="olderShown = true" />
                    </RowGroup>

                    <!-- A no that can still become a yes; it waits on nobody, so it is last and says so by where it is. -->
                    <RowGroup v-if="hooksOff.length > 0" :label="t(`approvalsView.hooksKeptOff`)">
                        <DisclosureRow
                            v-for="request in hooksOff"
                            :key="request.digest"
                            :title="hookSetName(request)"
                            :description="`${t(`approvalsView.hooksFound`)} ${timeAgo(request.seenAt)}`"
                            :open="opened === request.digest"
                            controls="under"
                            @update:open="(open: boolean) => setOpened(request.digest, open)"
                        >
                            <template #lead="{ mark }"><KindMark icon="shield" :size="mark" idle /></template>
                            <template v-if="canShip" #control>
                                <Button :label="t(`approvalsView.letThemRun`)" size="small" tier="quiet" :disabled="approveHooks.isPending.value" @click="letHooksRun(request)" />
                            </template>
                            <template #below><div class="pt-1 pb-1"><HookSetBody :request="request" /></div></template>
                        </DisclosureRow>
                    </RowGroup>
                </div>
            </Await>

            <RejectDialog :item="rejecting" :platform-of="platformOf" :logo-of="logoOf" :loading="remove.isPending.value" @cancel="rejecting = undefined" @confirm="reject" />

            <ConfirmDialog
                :open="approvingAll"
                :header="t(`approvalsView.approveEverythingWaiting`)"
                :confirm-label="t(`approvalsView.approve2`, { count: approvableAll.length })"
                confirm-icon="check"
                :description="t(`approvalsView.eachGoesAheadOn`)"
                :destructive="false"
                :items="approvableAll"
                @cancel="approvingAll = false"
                @confirm="approveAll"
            >
                <template #item="{ item }">
                    <ApprovalMark :item="item" :name="platformOf(item)" :logo="logoOf(item)" :size="20" />
                    <span class="truncate">{{ headline(item) }}</span>
                </template>
            </ConfirmDialog>
        </template>
    </SplitView>
</template>
