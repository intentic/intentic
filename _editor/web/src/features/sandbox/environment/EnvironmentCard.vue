<script setup lang="ts">
import type { Environment, EnvironmentItem, EnvironmentRuntimeDecision } from "@intentic/sandbox-contract/schemas/environment";
import { Button, Code, ConfirmDialog, formatList, Notice, type NoticeModel, RowGroup, RowNote, SegmentedControl, StatusBadge, ui } from "@intentic/ui";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, nextTick, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { ENVIRONMENT_CONTENTS } from "../../../lib/queryKeys";
import { useOperation } from "../../../workbench/operations/operations";
import { sandboxRaw } from "../../../client/sandbox/sandboxRaw";
import { ENVIRONMENT_KEY, useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import { useEnvironmentContents } from "./useEnvironmentContents";
import { useTier } from "../../../client/sandbox/useTier";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import HostedRebuild from "./rebuild/HostedRebuild.vue";
import ComposeRebuild from "./rebuild/ComposeRebuild.vue";
import LiveApply from "./rebuild/LiveApply.vue";
import { useLiveApply } from "./rebuild/useLiveApply";
import { rebuildRouteOf } from "./rebuild/rebuildRoute";
import { REBUILD_ANCHOR } from "./rebuildAnchor";
import { turnedOffAt } from "./environmentItem";
import { environmentVisual, runtimeInstallVisual } from "./environmentVisual";
import HostRecreate from "../../capabilities/connect/hosts/HostRecreate.vue";
import EnvironmentContents from "./EnvironmentContents.vue";
import NixMigrationOffer from "./NixMigrationOffer.vue";
import RuntimeInstalls from "./RuntimeInstalls.vue";
import DiffToolbar from "../../workspace/viewers/DiffToolbar.vue";
import DiffView from "../../workspace/viewers/DiffView.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";

// The sandbox's environment, read two ways: contents leads as the approval surface, the Dockerfile diff
// sits behind a pill. The decision (and its rebuild) is the card's first row, above both views: it
// concerns the environment's state, not its display, and the header badge it answers sits right above
// it. Approval pins the content's hash, and the rebuild itself runs outside the container (see
// HostRecreate).

const t = useT();

const queryClient = useQueryClient();
// The card's decisions (approve, reject, a runtime install's answer, taking a tool out), kept in the operations ledger
// rather than here: the write lands whether or not this card is still open, and its refusal must still be there to read
// beside the button it was pressed at. One at a time, so two decisions never race each other's write; the run's tag is
// where it was pressed.
const decision = useOperation<void>(`environment/decide`);
const busy = decision.busy;
const notice = decision.failure;
/* A role-gate refusal is not a fault, so it is not reported as one. */
const actionNotice = computed<NoticeModel | undefined>(() =>
    notice.value?.detail === `not a sandbox maintainer`
        ? { tone: `warning`, title: t(`sandbox.environmentCard.onlySandboxMaintainerDecide`) }
        : notice.value,
);

const { canShip: canOperate, isOwner } = useTier();

// The derived environment state (shared with the shell's rebuild banner via one vue-query fetch).
const { state, query, isFetching, proposal, pending, applied, recurring, slug, localImage, nixProfile } = useEnvironment();

// A hosted sandbox has no host to run `ic` on, so its rebuild is a platform button (HostedRebuild) rather
// than a device command (HostRecreate). Read off the active sandbox's platform row.
const { active } = useSandbox();
const hosted = computed(() => (active.value?.hosted ? active.value.id : undefined));

// Named Recipe/Contents, not Source/Simplified: the plain view isn't the lesser one.
const view = ref<`contents` | `recipe`>(`contents`);
const VIEWS = computed(
    () =>
        [
            { label: t(`sandbox.environmentCard.contents`), value: `contents`, title: t(`sandbox.environmentCard.whatSandboxInstalled`) },
            { label: t(`sandbox.environmentCard.recipe`), value: `recipe`, title: t(`sandbox.environmentCard.overlayDockerfileBuilt`) },
        ] as const,
);

// Runs only while Contents is selected (probing versions spawns processes).
const {
    groups,
    contents,
    loading,
    fetching,
    error: contentsError,
    refresh: reprobe,
    readAt,
} = useEnvironmentContents(() => view.value === `contents`);
// When the recipe last changed under an open card (the watch below re-reads Contents then): rows read before it cannot
// mark what the change proposes, so they do not count as its review.
const recipeChangedAt = ref(0);
// The proposal whose review is on screen: Approve answers what was shown, never a collapsed row a second old (on the
// phone the owner approved 1 s after the row appeared). Contents counts once its read has settled; the Recipe pill is
// the diff itself, drawn from the proposal the moment it is picked. Latched per proposal, so a background re-probe does
// not take the button away again, while a new proposal (a new hash) waits for its own rows. Latched before the render
// that draws the rows, so that render is the one that enables the button.
const shownFully = (): boolean =>
    view.value === `recipe` ||
    (!loading.value && !fetching.value && contentsError.value === undefined && readAt.value >= recipeChangedAt.value);
const reviewedHash = ref<string>();
watch(
    () => (shownFully() ? proposal.value?.hash : undefined),
    (hash) => {
        if (hash !== undefined) {
            reviewedHash.value = hash;
        }
    },
    { immediate: true },
);
const reviewed = computed(() => proposal.value !== undefined && reviewedHash.value === proposal.value.hash);
// What approving changes, said beside the button: the blocks Contents marks as awaiting it.
const proposedItems = computed(() => groups.value.flatMap((group) => group.items).filter((item) => item.state === `awaiting-approval`));
const proposalSummary = computed(() =>
    proposedItems.value.length > 0
        ? t(`sandbox.environmentCard.proposalAdds`, { names: proposedItems.value.map((item) => item.name).join(`, `) })
        : t(`sandbox.environmentCard.proposalChanges`),
);

// What a rebuild with nothing left to approve would bring, named above its button with where each is turned off: a
// capability's block (the privacy shield's readers above all) arrives with no proposal, so there is nothing to reject,
// and the card once offered only the rebuild, as if building it were the one way on.
const arriving = computed(() =>
    groups.value
        .flatMap((group) => group.items)
        .filter((item) => item.state === `after-rebuild`)
        .map((item) => ({ item, offAt: canOperate.value ? turnedOffAt(item) : undefined })),
);

// Each item's state (awaiting approval, arrives after rebuild) derives from the recipe, so a decision made here, or a
// proposal an agent drafts, must re-read contents; otherwise it shows stale until the tab is toggled off and on.
watch(
    () => [state.value?.proposal?.hash, state.value?.approved?.hash, state.value?.appliedHash, state.value?.custom?.hash].join(`|`),
    (next, previous) => {
        if (previous !== undefined && next !== previous) {
            recipeChangedAt.value = Date.now();
            void queryClient.invalidateQueries({ queryKey: ENVIRONMENT_CONTENTS.of() });
        }
    },
    // Synchronous, ahead of the review latch above: a proposal arriving under settled rows must not be latched in the
    // same flush it appears, before this has said those rows predate it.
    { flush: `sync` },
);

// Refreshes both reads and forces a re-probe, so a newly installed tool doesn't need a restart to show up.
const load = async (): Promise<void> => {
    reprobe();
    await query.refetch();
};

// Entries still asking: a dismissed install is a decided one, and a stale one (unused for weeks) asks nothing now, so
// neither is a reason to show this card.
const awaiting = computed(() => recurring.value.filter((entry) => entry.declined !== true && entry.stale !== true));

// Where the last decision was pressed, so a refusal is said beside that button: the proposal's decision is on the
// card's first row, a runtime install's at the foot of its own list, and one spot for both is far from one of them.
// One action between them, still, so the two never race each other's write.
type DecidedAt = `step` | `installs` | `contents`;
const decidedAt = computed(() => (decision.operation.value?.tag ?? `step`) as DecidedAt);
// The card's own state says how it went, so a decision raises a receipt only when it ends with the card closed.
const decide = async (at: DecidedAt, write: () => Promise<Environment>): Promise<void> => {
    if (busy.value) {
        return;
    }
    await decision.run({
        what: t(`sandbox.environmentCard.updating`),
        tag: at,
        done: () => t(`sandbox.environmentCard.updated`),
        failed: t(`sandbox.environmentCard.couldNotUpdate`),
        task: async () => {
            queryClient.setQueryData(ENVIRONMENT_KEY, await write());
        },
    });
};
const approve = (): Promise<void> => {
    const hash = proposal.value?.hash;
    return hash === undefined ? Promise.resolve() : decide(`step`, () => sandboxRaw(`POST /environment/approve`, { input: { hash } }));
};
const reject = (): Promise<void> => decide(`step`, () => sandboxRaw(`POST /environment/reject`));

// TAKING TOOLS OUT, confirmed by name first: one from its opened chip, several picked through Select. An approved one
// stays until the next rebuild, which the card then asks for like any other change; one still waiting for approval is
// only a request, dropped with nothing to rebuild.
const removing = ref<EnvironmentItem[]>([]);
const removeWords = computed(() => {
    const [item, ...others] = removing.value;
    if (item === undefined) {
        return undefined;
    }
    if (others.length > 0) {
        return {
            header: t(`sandbox.environmentCard.removeManyHeader`, { count: removing.value.length }),
            body: t(`sandbox.environmentCard.removeMany`, { names: formatList(removing.value.map((each) => each.name)) }),
        };
    }
    const { name } = item;
    const bodies = {
        active: () => t(`sandbox.environmentCard.removeApproved`, { name }),
        "after-rebuild": () => t(`sandbox.environmentCard.removeUnbuilt`, { name }),
        "awaiting-approval": () => t(`sandbox.environmentCard.removeRequest`, { name }),
    };
    return { header: t(`sandbox.environmentCard.removeHeader`, { name }), body: bodies[item.state]() };
});
// One block after another, never at once: each rewrite reads the section the one before it left.
const removeBlock = (block: string): Promise<Environment> => sandboxRaw(`POST /environment/remove`, { input: { block } });
// A batch's answer, one install after another for the same reason as removals: each decision rewrites the ledger.
type InstallAnswer = EnvironmentRuntimeDecision[`decision`];
const decideInstall = (tool: string, answer: InstallAnswer): Promise<Environment> => sandboxRaw(`POST /environment/runtime-install`, { input: { tool, decision: answer } });
const decideInstalls = (tools: readonly string[], answer: InstallAnswer): Promise<void> => {
    const [first, ...rest] = tools;
    return first === undefined
        ? Promise.resolve()
        : decide(`installs`, () => rest.reduce((previous, tool) => previous.then(() => decideInstall(tool, answer)), decideInstall(first, answer)));
};
const remove = (): Promise<void> => {
    const [first, ...rest] = removing.value.flatMap((item) => (item.block === undefined ? [] : [item.block]));
    removing.value = [];
    return first === undefined
        ? Promise.resolve()
        : decide(`contents`, () => rest.reduce((previous, block) => previous.then(() => removeBlock(block)), removeBlock(first)));
};

// A base compiled from a checkout rebuilds from that checkout, and that rebuild applies the approved recipe as well
// (ic rebases the overlay onto the image it builds). That rebuild lives on the Sandbox tab only: the same button on two
// tabs read as two different actions, so while a recipe waits this card points there instead of offering it again.
const fromCheckout = computed(
    () => pending.value !== undefined && localImage.value !== undefined && slug.value !== undefined && canOperate.value,
);

// How a rebuild happens from here, or why it doesn't (rebuildRoute.ts). Every lane draws something: the card once drew
// nothing at all for a container with no rebuild route, under a banner asking for one.
const route = computed(() =>
    rebuildRouteOf({
        pending: pending.value !== undefined,
        hosted: hosted.value !== undefined,
        owner: isOwner.value,
        composeManaged: state.value?.manager === `compose`,
        fromCheckout: fromCheckout.value,
        slug: slug.value,
    }),
);

// Whether the approved change can go into the running sandbox without a restart, offered before the rebuild then.
const { offered: liveOffered } = useLiveApply(() => slug.value);

// The way from the image's hand-written steps to the Nix profile (NixMigrationOffer.vue): for whoever may decide on the
// environment, and not over a proposal waiting for its decision, which is this card's first business. Named and marked as
// their chips are once Contents has read them.
const nixBlocks = computed(() => (canOperate.value && proposal.value === undefined ? (state.value?.nixMigration?.blocks ?? []) : []));
const nixTools = computed(() => {
    const items = groups.value.flatMap((group) => group.items);
    return nixBlocks.value.map((block) => {
        const item = items.find((candidate) => candidate.block === block);
        return { name: item?.name ?? block, visual: item === undefined ? runtimeInstallVisual(block, ``) : environmentVisual(item) };
    });
});

// Whether the first row has anything to hold: a proposal to decide, or the rebuild and what stands in for it.
const step = computed(() => proposal.value !== undefined || route.value !== undefined);

// ARRIVING ON THE BANNER'S LINK (`#sandbox-rebuild`) lands on the rebuild rather than the top of the page: the step is
// scrolled to and its button focused, or the step itself where it is a sentence. Watched rather than done once on mount,
// since the card draws only once the environment is read, after the router's own scroll found nothing to scroll to.
const currentRoute = useRoute();
const rebuildStep = ref<HTMLElement>();
let arrivedFor: string | undefined;
watch(
    [() => currentRoute.fullPath, rebuildStep],
    async ([path, element]) => {
        if (element === undefined || currentRoute.hash !== `#${REBUILD_ANCHOR}` || arrivedFor === path) {
            return;
        }
        arrivedFor = path;
        await nextTick();
        element.scrollIntoView({ block: `center`, behavior: `smooth` });
        // A real action button, not the command's OS tabs or its copy button, which come first in a command lane.
        (element.querySelector<HTMLElement>(`.p-button:not([disabled])`) ?? element).focus({ preventScroll: true });
    },
    { immediate: true, flush: `post` },
);
</script>

<template>
    <!-- A Nix profile alone draws it too: a sandbox whose tools all came through `environment nix` has no overlay. -->
    <RowGroup v-if="proposal || pending || applied || nixProfile || awaiting.length" :label="t(`sandbox.words.environment`)">
        <template #actions>
            <div class="flex flex-wrap items-center justify-end gap-2">
                <SegmentedControl v-model="view" :options="VIEWS" />
                <StatusBadge v-if="(applied || (nixProfile && !awaiting.length)) && !proposal && !pending" variant="success" :label="t(`sandbox.environmentCard.applied`)" dot />
                <StatusBadge v-else-if="pending && !proposal" variant="warning" :label="t(`sandbox.environmentCard.pendingRebuild`)" dot />
                <StatusBadge v-else variant="warning" :label="t(`sandbox.environmentCard.awaitingReview`)" dot />
                <button
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`ui.action.refresh`)"
                    v-tooltip.top="t(`ui.action.refresh`)"
                    @click="load"
                >
                    <!-- Uses `isFetching`, not `query.isFetching`: destructuring breaks the ref's auto-unwrap in templates, leaving the icon spin permanently true. -->
                    <Icon name="refresh" class="text-sm" :spin="isFetching" />
                </button>
            </div>
        </template>

        <!-- THE NEXT STEP LEADS THE CARD, under the badge that names it. It used to trail the longest list here, where
             it sat under "Installed at runtime" and read as an action on those rows, which have decisions of their
             own. No sentences around the buttons: the badge says what is waiting, the rows say what arrives, and
             each button's confirmation says what it costs. -->
        <RowNote v-if="step" variant="block" class="flex flex-col gap-3">
            <!-- Deciding comes first: approving changes what the rebuild builds, so it is the step that goes before.
                 Spinning only for its own press: a runtime install dismissed at the foot of the card holds these too,
                 but a wait drawn up here would be pinned to the wrong button. -->
            <template v-if="proposal">
                <p class="text-xs text-content">{{ proposalSummary }}</p>
                <div v-if="canOperate" class="flex flex-wrap items-center gap-2">
                    <Button tier="accent" :label="t(`ui.action.approve`)" size="small" :disabled="busy || !reviewed" :loading="busy && decidedAt === `step`" @click="approve">
                        <template #icon><Icon name="check" /></template>
                    </Button>
                    <Button
                        :label="t(`sandbox.environmentCard.reject`)"
                        size="small"
                        tier="quiet" tone="danger"
                        :disabled="busy"
                        :loading="busy && decidedAt === `step`"
                        @click="reject"
                    >
                        <template #icon><Icon name="times" /></template>
                    </Button>
                </div>
                <p v-else class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.onlySandboxOwnerApprove`) }}</p>
            </template>

            <!-- The rebuild, or the sentence standing in for it: the banner's link lands here, so it is never empty.
                 Focusable itself for the lanes that are a sentence, so arriving on one is read out rather than lost. -->
            <div v-if="route" :id="REBUILD_ANCHOR" ref="rebuildStep" tabindex="-1" class="flex flex-col gap-2 outline-none">
                <!-- Both waiting: deciding first folds the proposal into the one rebuild, so the order is said, and the
                     rebuild below drops a tier. -->
                <p v-if="proposal && pending" class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.decideFirst`) }}</p>
                <!-- What the rebuild brings, and for a capability's block the place that takes it back out, so not building
                     it is a choice the card offers too; an agent's block has its Remove on its chip below. -->
                <p v-else-if="pending && arriving.length > 0" class="text-xs text-content" data-environment-arriving>
                    {{ t(`sandbox.environmentCard.arrivesWithRebuild`) }}
                    <template v-for="({ item, offAt }, index) in arriving" :key="item.id">
                        <span class="font-medium">{{ item.name }}</span>
                        <template v-if="offAt">
                            ·
                            <RouterLink :to="offAt.to" class="text-link hover:underline">{{ t(`sandbox.environmentContents.${offAt.link}`) }}</RouterLink>
                        </template>
                        <template v-if="index < arriving.length - 1">, </template>
                    </template>
                </p>
                <!-- The platform builds it, for the sandbox's owner alone (sandbox.routes.ts `hostedRebuild`): a maintainer, who
                     may approve the change above, still sees the build with no button rather than one answered "sandbox not found". -->
                <HostedRebuild
                    v-if="route === `hosted` && pending && hosted"
                    :sandbox-id="hosted"
                    :hash="pending.hash"
                    :content="pending.content"
                    :text="proposal !== undefined"
                />
                <p v-else-if="route === `owner-only`" class="text-2xs text-subtle">{{ t(`sandbox.environmentCard.onlySandboxOwnerRebuild`) }}</p>
                <!-- Compose owns the container: the edit to its file and Compose's redeploy, never the `ic` one-liner. -->
                <ComposeRebuild
                    v-else-if="route === `compose` && pending"
                    :hash="pending.hash"
                    :content="pending.content"
                    :credentials-file="state?.composeCredentials"
                />
                <!-- The checkout rebuild itself is on the Sandbox tab; this only points there. -->
                <p v-else-if="route === `checkout`" data-executor="checkout" class="text-2xs text-subtle">
                    {{ t(`sandbox.environmentCard.buildsWithCheckoutRebuild`) }}
                    <RouterLink :to="here(page.sandboxSettings())" class="font-medium text-link hover:underline">{{ t(`sandbox.environmentCard.sandboxTab`) }}</RouterLink>
                </p>
                <!-- Applied live first where it can be (LiveApply.vue: only added steps, a machine that can), the rebuild
                     a tier below it then. `bare`: no paragraph under the rebuild's button, since its confirmation says
                     what the rebuild costs; the class puts back the column `bare` drops, so a running log keeps its gap. -->
                <template v-else-if="route === `device` && pending && slug">
                    <LiveApply v-if="liveOffered" :slug="slug" :hash="pending.hash" :text="proposal !== undefined" />
                    <HostRecreate
                        :slug="slug"
                        :hash="pending.hash"
                        action="Rebuild"
                        bare
                        :text="proposal !== undefined || liveOffered"
                        class="flex flex-col gap-2"
                    />
                </template>
                <!-- A container the installer did not start: nothing here can rebuild it, and the recipe is what to take. -->
                <p v-else-if="route === `elsewhere`" class="text-xs text-content">{{ t(`sandbox.environmentCard.noRebuildHere`) }}</p>
            </div>

            <Notice v-if="actionNotice && decidedAt === `step`" :of="actionNotice" />
        </RowNote>

        <RowNote v-if="nixBlocks.length > 0" variant="block">
            <NixMigrationOffer :blocks="nixBlocks" :tools="nixTools" />
        </RowNote>

        <!-- `gap-5` must match the section spacing in <EnvironmentContents>, so sections keep one rhythm. -->
        <RowNote variant="block" class="flex flex-col gap-5">
            <!-- Leads in every state, including a pending proposal (incoming entries show marked as awaiting approval). -->
            <EnvironmentContents
                v-if="view === `contents`"
                :loaded="contents"
                :removable="canOperate"
                :busy="busy"
                @remove="(items) => (removing = items)"
            />

            <!-- A proposal awaiting the owner's decision, diffed against the approved custom section; capability fragments are daemon-owned and not up for review here. -->
            <template v-else-if="proposal">
                <div class="flex h-72 flex-col overflow-hidden rounded-lg border border-line">
                    <DiffToolbar path="environment.custom.Dockerfile" />
                    <DiffView
                        :key="proposal.hash"
                        :before="state?.custom?.content ?? ''"
                        :after="proposal.content"
                        path="environment.custom.Dockerfile"
                        class="min-h-0 flex-1"
                    />
                </div>
            </template>

            <!-- Approved but not yet built; the rebuild command pins this exact content's hash. -->
            <Code v-else-if="pending" :code="pending.content" lang="docker" :label="t(`sandbox.environmentCard.approvedOverlayPendingRebuild`)" />

            <!-- The active overlay the running container was built from. -->
            <Code v-else-if="applied" :code="applied.content" lang="docker" :label="t(`sandbox.environmentCard.activeOverlay`)" />

            <!-- A removal pressed in Contents is refused right under the list it was pressed in. -->
            <Notice v-if="actionNotice && decidedAt === `contents`" :of="actionNotice" />

            <!-- Runtime installs sessions keep making, cross-session and drift-corroborated; fixable ones are usually already drafted into the proposal above.
                 The card ends on this list: its rows carry their own decisions, and nothing card-wide follows them. -->
            <RuntimeInstalls
                v-if="recurring.length"
                :entries="recurring"
                :can-operate="canOperate"
                :busy="busy"
                @decide="decideInstalls"
            />

            <Notice v-if="actionNotice && decidedAt === `installs`" :of="actionNotice" />
        </RowNote>

        <ConfirmDialog
            :open="removeWords !== undefined"
            :header="removeWords?.header ?? ``"
            :description="removeWords?.body"
            :confirm-label="t(`sandbox.environmentCard.remove`)"
            confirm-icon="trash"
            @cancel="removing = []"
            @confirm="remove"
        />
    </RowGroup>
</template>
