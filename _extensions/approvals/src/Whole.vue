<!-- One thing of this queue, opened on the Agents board (`AskSource.card`): the card its state asks for, with everything that can be
done about it in place. A post is changed by pressing its words, a time by pressing it; a yes starts a ten-second hold that is
counted down here, where it was pressed, with the way to call it back. -->
<script setup lang="ts">
import { type ApprovalSummary, type ApprovalUpsert, blockedGroups, type PostApprovalSummary, postLength, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { type AgentRunBooking, type AgentRunChoice, formatCount, Notice, type NoticeModel, NoticeStack, useAsyncAction, useNow } from "@intentic/extension-ui";
import { computed, ref } from "vue";
import { hooksId, LEDGER, placeOf, UNREADABLE, unreadableIn } from "./board/asks";
import { isHeld, movementOf } from "./board/queue";
import { queueReads } from "./board/reads";
import BlockedCard from "./cards/BlockedCard.vue";
import DoneCard from "./cards/DoneCard.vue";
import HooksCard from "./cards/HooksCard.vue";
import ItemCard from "./cards/ItemCard.vue";
import MendingCard from "./cards/MendingCard.vue";
import MovingCard from "./cards/MovingCard.vue";
import { host } from "./host";
import { limitOf, outOf, type PostSize, postsATitle } from "./postText";
import PostText from "./PostText.vue";
import RejectDialog from "./RejectDialog.vue";
import { approveWithPasskey, passkeyCosignOf } from "./passkeyApprove";
import { useApprovals } from "./useApprovals";
import { useHookRequests } from "./useHookRequests";
import { usePlatformCatalog } from "./usePlatformCatalog";
import { CONTINUE, continueAll, headlineOf } from "./writes/continueAll";
import { justApproved, noteApproved } from "./writes/justApproved";
import { usePostEdit } from "./writes/usePostEdit";
import { t } from "./i18n.js";

const { id } = defineProps<{ /** The ask's (board/asks.ts): an item's own, a hook set's, or one of the two that are no item's. */ id: string }>();

const { approvals, limits, fixes, madeIn, loaded, save, remove, fix, reread } = useApprovals();
const { hookSets, approve: approveHooks, dismiss: dismissHooks } = useHookRequests();
// Below maintainer, the queue is read-only (the daemon floors the mutation too); a viewer can still watch.
const canShip = computed(() => tierAtLeast(host().sandbox.role(), `maintainer`));
const { notice: actionError, run } = useAsyncAction();

const item = computed(() => approvals.value.find((entry) => entry.id === id));
const fixing = computed(() => fixes.value?.[id]);
const request = computed(() => hookSets.value.find(({ digest }) => hooksId(digest) === id));
// What one wall stopped is one ask, under the id of the first of them.
const blocked = computed(() => blockedGroups(approvals.value).find(([first]) => first.id === id));
const queue = queueReads();
const unreadable = computed(() => unreadableIn(queue.value));

const now = useNow(() => item.value?.status === `approved` || item.value?.status === `running`);
const movement = computed(() => (item.value === undefined ? undefined : movementOf(item.value, approvals.value, now.value)));
// On the card it was approved on, whose own line says where it goes; the rows it is opened from elsewhere do not.
const place = computed(() => (item.value === undefined || isHeld(item.value, approvals.value, now.value, justApproved()) ? undefined : placeOf(item.value)));
const behindBlocked = computed(() => item.value !== undefined && waitsBehind(item.value, approvals.value)?.status === `blocked`);

// Platform display data from the enabled extensions' catalogs; falls back to a monogram if none is installed.
const platformCatalog = usePlatformCatalog();
const platformOf = (entry: ApprovalSummary): string =>
    entry.kind === `post` ? (platformCatalog.value.get(entry.platform)?.name ?? `${entry.platform.charAt(0).toUpperCase()}${entry.platform.slice(1)}`) : ``;
const logoOf = (entry: ApprovalSummary): string | undefined => (entry.kind === `post` ? platformCatalog.value.get(entry.platform)?.logo : undefined);

const press = (task: () => Promise<unknown>, failed: string): Promise<void> => run(async () => void (await task()), failed);

// A yes pins this exact set from the next turn on; dismissing keeps it off without asking again.
const letHooksRun = (digest: string): Promise<void> => press(() => approveHooks.mutateAsync(digest), t(`approvalsView.couldntApproveHooks`));
const keepHooksOff = (digest: string): Promise<void> => press(() => dismissHooks.mutateAsync(digest), t(`approvalsView.couldntDismissHooks`));

// Approve, retry, put-back and reschedule are all a re-post of the whole item with one field changed (upsert by id).
const patch = (entry: ApprovalSummary, changes: Partial<Pick<ApprovalSummary, `status` | `scheduledAt`>>): Promise<void> =>
    press(() => save.mutateAsync({ ...entry, ...changes }), t(`approvalsView.couldntUpdateIt`));

// One post editable at a time, saved as typed (writes/usePostEdit.ts). The words and their write are the window's, so a card
// closed mid-word loses neither.
const edit = usePostEdit(id, reread);
// A press on a post's words makes them typeable where they are (PostText.vue); leaving them writes the last of them.
const openEdit = (post: PostApprovalSummary): Promise<void> => run(() => edit.open(post), t(`approvalsView.couldntSaveChanges`));
const closeEdit = (): Promise<void> => run(() => edit.close(), t(`approvalsView.couldntSaveChanges`));

// Flushes pending keystrokes before acting, so approving right after a fix doesn't publish the pre-edit text; words the
// daemon refused stop it, said beside them (`edit.refusal`).
const settled = (act: () => Promise<unknown>): Promise<void> =>
    run(async () => {
        if (await edit.flush()) {
            await act();
        }
    }, t(`approvalsView.couldntUpdateIt`));

// The item as the queue holds it now, an edit just sent included.
const current = (entry: ApprovalSummary): ApprovalSummary => approvals.value.find((held) => held.id === entry.id) ?? entry;
// The hold it starts is counted down on this card.
const sayYes = async (yes: ApprovalUpsert): Promise<void> => {
    noteApproved(yes.id);
    await save.mutateAsync(yes);
};
// (2026-11-28) A passkey's yes, its assertion posted with it (passkeyApprove.ts); the only one an item requiring it gets.
const approveByPasskey = (entry: ApprovalSummary): Promise<void> =>
    settled(() => approveWithPasskey(current(entry), sayYes));
const approve = (entry: ApprovalSummary): Promise<void> =>
    passkeyCosignOf(entry) === `required` ? approveByPasskey(entry) : settled(() => sayYes({ ...current(entry), status: `approved` }));

const continuing = host().operations.use(CONTINUE(id));
const continueNotice = computed<NoticeModel | undefined>(() => {
    const failure = continuing.failure.value;
    return failure === undefined || blocked.value === undefined ? undefined : { tone: `danger`, title: failure.title, detail: failure.detail };
});
const goOn = (group: readonly [ApprovalSummary, ...ApprovalSummary[]]): Promise<void> => {
    noteApproved(group[0].id);
    return continueAll(group, reread);
};

// An agent on what stopped a failed one. A booked run carries the model it is booked on.
const startFix = (pick: AgentRunChoice | undefined, mode: FixResume | undefined, booking: AgentRunBooking | undefined): Promise<void> => {
    const standing = host().models.agentRun(FIX_JOB);
    const named = pick ?? (booking !== undefined && standing.model !== `` ? standing : undefined);
    return press(() => fix.mutateAsync({ id, mode, pick: named === undefined ? undefined : runPickOf(named), ...booking }), t(`failure.couldntFix`));
};

// Reject destroys a file, so it asks first, holding the thing it is asking about.
const rejecting = ref<ApprovalSummary | undefined>(undefined);
const reject = (entry: ApprovalSummary): Promise<void> => {
    rejecting.value = undefined;
    return press(() => remove.mutateAsync(entry.id), t(`approvalsView.couldntRemoveIt`));
};

// Post length against the platform's limit: going over doesn't make a worse post, it makes no post. Said while the words are
// being written and once they come near the limit; a short post's count answers nothing anyone asked. Read off the live
// field while editing (writes/usePostEdit.ts), so the number tracks each keystroke.
const NEAR_LIMIT = 0.9;
const length = computed((): PostSize | undefined => {
    const post = item.value;
    if (post?.kind !== `post`) {
        return undefined;
    }
    // Held to by the daemon, which refuses a yes past it, or only the card's word, which this warns of.
    const bound = limits.value[id];
    const limit = bound?.limit ?? limitOf(post.platform, platformCatalog.value);
    const count = postLength(edit.editing.value ? edit.content.value : post.content, bound?.count);
    if (limit === undefined) {
        return edit.editing.value ? { words: t(`approvalsView.characters`, { count: formatCount(count) }, count), over: false } : undefined;
    }
    const said = outOf(count, limit);
    if (count > limit) {
        return { words: t(`approvalsView.tooLong`, { length: said }), over: true, refused: bound !== undefined, account: bound?.account };
    }
    return edit.editing.value || count >= limit * NEAR_LIMIT ? { words: said, over: false } : undefined;
});

// The agent's own note on a post, held in `title` wherever the platform doesn't publish one (postText.ts).
const note = computed(() => (item.value?.kind === `post` && !postsATitle(item.value.platform, item.value.target) ? item.value.title : undefined));
const unread = computed<NoticeModel | undefined>(() =>
    loaded.value.state === `failed` ? { tone: `danger`, title: t(`approvalsView.couldntReadApprovals`), detail: loaded.value.error } : undefined,
);
</script>

<template>
    <div class="flex min-w-0 flex-col gap-3">
        <NoticeStack :of="[actionError, edit.refusal.value, continueNotice, unread]" />
        <ul v-if="id === UNREADABLE" class="flex flex-col gap-1 font-mono text-xs text-muted">
            <li v-for="file in unreadable" :key="file" class="wrap-anywhere">{{ file }}</li>
        </ul>
        <Notice v-else-if="id === LEDGER" tone="danger" size="sm">{{ t(`approvalsView.hookLedgerUnreadable`) }}</Notice>
        <HooksCard
            v-else-if="request"
            :request="request"
            :can-ship="canShip"
            :busy="approveHooks.isPending.value || dismissHooks.isPending.value"
            @dismiss="keepHooksOff(request.digest)"
            @approve="letHooksRun(request.digest)"
        />
        <!-- Continue is a yes to all one thing stopped, since the queue starts none of it while another is held. -->
        <BlockedCard
            v-else-if="blocked"
            :group="blocked"
            :maker="madeIn[id]"
            :can-ship="canShip"
            :busy="continuing.busy.value"
            @continue="goOn(blocked)"
            @reject="(entry) => (rejecting = entry)"
        />
        <template v-else-if="item">
            <MovingCard
                v-if="(item.status === `approved` || item.status === `running`) && movement"
                :item="item"
                :movement="movement"
                :behind-blocked="behindBlocked"
                :place="place"
                :maker="madeIn[id]"
                :now="now"
                :can-ship="canShip"
                :disabled="save.isPending.value"
                @hold="patch(item, { status: `proposed`, scheduledAt: undefined })"
                @now="patch(item, { scheduledAt: Date.now() })"
                @reschedule="(at) => patch(item!, { scheduledAt: at })"
                @reject="rejecting = item"
            />
            <DoneCard v-else-if="item.status === `done`" :item="item" :place="place" :maker="madeIn[id]" :can-ship="canShip" @remove="rejecting = item" />
            <MendingCard v-else-if="item.status === `failed` && fixing?.ongoing" :item="item" :fix="fixing" :place="place" :maker="madeIn[id]" :can-ship="canShip" @reject="rejecting = item" />
            <ItemCard
                v-else
                :item="item"
                :maker="madeIn[id]"
                :can-ship="canShip"
                :disabled="save.isPending.value"
                :length="length"
                :note="note"
                :fix="fixing"
                :mendable="fixes !== undefined"
                :mending="fix.isPending.value"
                @approve="approve(item)"
                @passkey="approveByPasskey(item)"
                @reject="rejecting = item"
                @reschedule="(at) => patch(item!, { scheduledAt: at })"
                @fix="startFix"
            >
                <!-- Read and written in the same column and measure (PostText.vue). -->
                <template v-if="item.kind === `post`" #words>
                    <PostText
                        v-model:content="edit.content.value"
                        v-model:title="edit.title.value"
                        :post="item"
                        :label="headlineOf(item)"
                        :writable="canShip"
                        :writing="edit.editing.value"
                        @open="openEdit(item)"
                        @close="closeEdit"
                        @touch="edit.touch()"
                    />
                </template>
            </ItemCard>
        </template>
        <RejectDialog :item="rejecting" :platform-of="platformOf" :logo-of="logoOf" :loading="remove.isPending.value" @cancel="rejecting = undefined" @confirm="reject" />
    </div>
</template>
