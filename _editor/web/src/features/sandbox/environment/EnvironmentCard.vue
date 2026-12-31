<script setup lang="ts">
import type { Environment, EnvironmentItem, EnvironmentRuntimeDecision } from "@intentic/sandbox-contract/schemas/environment";
import { Button, Code, ConfirmDialog, formatList, Notice, type NoticeModel, RowGroup, RowNote, SegmentedControl, StatusBadge, ui, useRemembered } from "@intentic/ui";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { ENVIRONMENT_CONTENTS } from "../../../lib/queryKeys";
import { useOperation } from "../../../workbench/operations/operations";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { ENVIRONMENT_KEY, useEnvironment } from "../../../models/sandbox/environment/useEnvironment";
import { useEnvironmentContents } from "./useEnvironmentContents";
import { useTier } from "../../../client/sandbox/useTier";
import HostedRebuild from "./rebuild/HostedRebuild.vue";
import ComposeRebuild from "./rebuild/ComposeRebuild.vue";
import DeviceApplyStep from "../../capabilities/connect/hosts/DeviceApplyStep.vue";
import { REBUILD_ANCHOR } from "../../../models/sandbox/environment/rebuildAnchor";
import { useEnvironmentStanding } from "./environmentStanding";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import { settingHash } from "../../../workbench/hub/hubSearch";
import { useStepLanding } from "../../../workbench/hub/stepLanding";
import { environmentVisual, runtimeInstallVisual } from "./environmentVisual";
import EnvironmentContents from "./EnvironmentContents.vue";
import NixMigrationOffer from "./NixMigrationOffer.vue";
import StepLead, { type StepText } from "../../../parts/sandbox/StepLead.vue";
import StepRow from "../../../parts/sandbox/StepRow.vue";
import RuntimeInstalls from "./RuntimeInstalls.vue";
import DiffToolbar from "../../workspace/viewers/DiffToolbar.vue";
import DiffView from "../../workspace/viewers/DiffView.vue";
import { useT } from "@intentic/ui/i18n";
import { here, page } from "../../../lib/routes/links";
import { usePageAdvanced } from "../../../parts/sandbox/pageDetail";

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

const { canShip: canOperate } = useTier();

// The derived environment state (shared with the shell's rebuild banner via one vue-query fetch).
const { state, query, isFetching, proposal, pending, applied, recurring, slug, nixProfile } = useEnvironment();

// Named Recipe/Contents, not Source/Simplified: the plain view isn't the lesser one. The Recipe pill is the page's
// Advanced side (SandboxEnvironment.vue): Simple reads, and approves, what the sandbox has.
const picked = useRemembered<`contents` | `recipe`>(`environment.view`, `contents`, `place`, [`contents`, `recipe`]);
const advanced = usePageAdvanced();
const view = computed({
    get: () => (advanced.value ? picked.value : `contents`),
    set: (next: `contents` | `recipe`) => {
        picked.value = next;
    },
});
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
// What approving changes, said beside the buttons: the blocks Contents marks as awaiting it.
const proposedItems = computed(() => groups.value.flatMap((group) => group.items).filter((item) => item.state === `awaiting-approval`));
const proposalSummary = computed(() =>
    proposedItems.value.length > 0
        ? t(`sandbox.environmentCard.proposalAdds`, { names: proposedItems.value.map((item) => item.name).join(`, `) })
        : t(`sandbox.environmentCard.proposalChanges`),
);

// What a rebuild with nothing left to approve would bring, named above its step. Names alone: where a capability's block
// is turned off is said on its chip's card below, and a link beside the name read as a second thing to do here.
const arriving = computed(() =>
    pending.value === undefined || proposal.value !== undefined
        ? ``
        : formatList(
              groups.value
                  .flatMap((group) => group.items)
                  .filter((item) => item.state === `after-rebuild`)
                  .map((item) => item.name),
          ),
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
    return hash === undefined ? Promise.resolve() : decide(`step`, () => sandboxRpc.environment.approve({ hash }));
};
const reject = (): Promise<void> => decide(`step`, () => sandboxRpc.environment.reject());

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
const removeBlock = (block: string): Promise<Environment> => sandboxRpc.environment.remove({ block });
// A batch's answer, one install after another for the same reason as removals: each decision rewrites the ledger.
type InstallAnswer = EnvironmentRuntimeDecision[`decision`];
const decideInstall = (tool: string, answer: InstallAnswer): Promise<Environment> => sandboxRpc.environment.decideRuntimeInstall({ tool, decision: answer });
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

// How the approved change gets here, or why it doesn't (rebuildRoute.ts, read alike by an environment need's card). Every
// lane draws something: the card once drew nothing at all for a container with no rebuild route, under a banner asking
// for one. A hosted sandbox has no host to run `ic` on, so its rebuild is the platform's (HostedRebuild); one built from
// a checkout rebuilds on the Sandbox tab only, since the same button on two tabs read as two different actions.
// Where the change can go into the running sandbox without a restart the step is an apply, and with a newer release
// waiting as well it is the update that brings both, each in its own words throughout (environmentStanding.ts).
const { route, hosted, liveStep, underway, withUpdate, version, badge } = useEnvironmentStanding();
// THE STEP IN TWO LINES: what taking it does, by name, and the one fact that decides whether to take it now. It was one
// sentence with its button under it ("Goes in with the update to 1.480.0"), which said when but not what goes in, and left
// the rest of the card's width empty (2026-12-27).
const stepTitle = computed(() => {
    if (withUpdate.value) {
        return t(`sandbox.environmentCard.updateTitle`, { version: version.value ?? `` });
    }
    return arriving.value === `` ? t(`sandbox.environmentCard.approvedTitle`) : t(`sandbox.environmentCard.addTitle`, { names: arriving.value });
});
const stepDetail = computed(() => {
    // Both waiting: deciding first folds the proposal into the one restart, so the order is said, and the step drops a tier.
    if (proposal.value !== undefined) {
        return withUpdate.value ? t(`sandbox.environmentCard.decideFirstUpdate`) : t(`sandbox.environmentCard.decideFirst`);
    }
    if (route.value === `owner-only`) {
        return withUpdate.value ? t(`sandbox.sandboxUpdateCard.ownerRestartsHosted`) : t(`sandbox.environmentCard.onlySandboxOwnerRebuild`);
    }
    // A container the installer did not start: nothing here can rebuild it, and the recipe is what to take.
    if (route.value === `elsewhere`) {
        return t(`sandbox.environmentCard.noRebuildHere`);
    }
    if (withUpdate.value) {
        return arriving.value === `` ? t(`sandbox.environmentCard.bringsApproved`) : t(`capabilities.hostRecreate.stepAdds`, { names: arriving.value });
    }
    return liveStep.value ? t(`sandbox.environmentCard.applyCost`) : t(`sandbox.environmentCard.rebuildCost`);
});
// With the release's own news a link away where the step brings one.
const stepText = computed((): StepText => ({
    title: stepTitle.value,
    detail: stepDetail.value,
    link: withUpdate.value
        ? { label: t(`sandbox.sandboxUpdateCard.whatsNew`), to: here(page.sandboxSettings(undefined, { hash: UPDATE_ACTION_ANCHOR })) }
        : undefined,
}));
// The way from the image's hand-written steps to the Nix profile (NixMigrationOffer.vue): for whoever may decide on the
// environment, and not over a proposal waiting for its decision or a change going in, which is this card's first business. Named and marked as
// their chips are once Contents has read them.
const nixBlocks = computed(() => (canOperate.value && proposal.value === undefined && !underway.value ? (state.value?.nixMigration?.blocks ?? []) : []));
const nixTools = computed(() => {
    const items = groups.value.flatMap((group) => group.items);
    return nixBlocks.value.map((block) => {
        const item = items.find((candidate) => candidate.block === block);
        return { name: item?.name ?? block, visual: item === undefined ? runtimeInstallVisual(block, ``) : environmentVisual(item) };
    });
});

// ARRIVING ON THE BANNER'S LINK (`#sandbox-rebuild`) lands on the step rather than the top of the page.
const rebuildStep = ref<HTMLElement>();
useStepLanding(REBUILD_ANCHOR, rebuildStep);
</script>

<template>
    <!-- A Nix profile alone draws it too: a sandbox whose tools all came through `environment nix` has no overlay. -->
    <RowGroup v-if="proposal || pending || applied || nixProfile || awaiting.length" :label="t(`sandbox.words.environment`)">
        <template #actions>
            <div class="flex flex-wrap items-center justify-end gap-2">
                <SegmentedControl v-if="advanced" v-model="view" :options="VIEWS" turns />
                <StatusBadge v-if="(applied || (nixProfile && !awaiting.length)) && !proposal && !pending" variant="success" :label="t(`sandbox.environmentCard.applied`)" />
                <!-- Going in now, the step right under it says so and how far; a badge saying it too would be a second loader. -->
                <StatusBadge v-else-if="pending && !proposal && !underway" v-bind="badge" />
                <!-- A decision waiting on whoever may take it: the one state of this card that asks for a hand. -->
                <StatusBadge v-else-if="proposal || !pending" variant="warning" :label="t(`sandbox.environmentCard.awaitingReview`)" :loud="canOperate" />
                <button
                    type="button"
                    :class="ui.iconButton()"
                    :aria-label="t(`ui.action.refresh`)"
                    v-tooltip.top="t(`ui.action.refresh`)"
                    @click="load"
                >
                    <!-- Uses `isFetching`, not `query.isFetching`: destructuring breaks the ref's auto-unwrap in templates, leaving the icon spin permanently true.
                         Still while a change goes in: the re-reads that follow it are not the reader's, and the step has its own progress. -->
                    <Icon name="refresh" class="text-sm" :spin="isFetching && !underway" />
                </button>
            </div>
        </template>

        <!-- THE NEXT STEP LEADS THE CARD, under the badge that names it. It used to trail the longest list here, where
             it sat under "Installed at runtime" and read as an action on those rows, which have decisions of their
             own. Each step is a row like the rest of the card's: what it does at the start, its press at the end.

             Deciding comes first: approving changes what the rebuild builds, so it is the step that goes before.
             Spinning only for its own press: a runtime install dismissed at the foot of the card holds these too,
             but a wait drawn up here would be pinned to the wrong button. -->
        <RowNote v-if="proposal || (actionNotice && decidedAt === `step`)" variant="block" class="flex flex-col gap-3">
            <StepRow v-if="proposal">
                <template #lead><StepLead :title="proposalSummary" :detail="canOperate ? undefined : t(`sandbox.environmentCard.onlySandboxOwnerApprove`)" /></template>
                <template v-if="canOperate" #default>
                    <Button tier="accent" :label="t(`ui.action.approve`)" size="small" :disabled="busy || !reviewed" :loading="busy && decidedAt === `step`" @click="approve">
                        <template #icon><Icon name="check" /></template>
                    </Button>
                    <Button :label="t(`sandbox.environmentCard.reject`)" size="small" tier="quiet" tone="danger" :disabled="busy" @click="reject">
                        <template #icon><Icon name="times" /></template>
                    </Button>
                </template>
            </StepRow>
            <Notice v-if="actionNotice && decidedAt === `step`" :of="actionNotice" />
        </RowNote>

        <!-- The rebuild, or the sentence standing in for it: the banner's link lands here, so it is never empty.
             Focusable itself for the lanes that are a sentence, so arriving on one is read out rather than lost. -->
        <RowNote v-if="route" variant="block">
            <div :id="REBUILD_ANCHOR" ref="rebuildStep" tabindex="-1" class="flex flex-col gap-3 outline-none">
                <!-- Applied live where it can be, with the rebuild a quiet alternative beside it; the rebuild alone anywhere
                     else; and how far it is once pressed (DeviceApplyStep.vue, drawn alike on the need's card in the chat). -->
                <DeviceApplyStep v-if="route === `device` && pending && slug" :slug="slug" :hash="pending.hash" :names="arriving" :deferred="proposal !== undefined">
                    <template #lead><StepLead v-bind="stepText" /></template>
                </DeviceApplyStep>
                <!-- The platform builds it, for the sandbox's owner alone (sandbox.routes.ts `hostedRebuild`): a maintainer, who
                     may approve the change above, still sees the step with no button rather than one answered "sandbox not found". -->
                <HostedRebuild
                    v-else-if="route === `hosted` && pending && hosted"
                    :sandbox-id="hosted"
                    :hash="pending.hash"
                    :content="pending.content"
                    :text="proposal !== undefined"
                    :update="withUpdate"
                >
                    <template #lead><StepLead v-bind="stepText" /></template>
                </HostedRebuild>
                <template v-else>
                    <StepRow>
                        <template #lead><StepLead v-bind="stepText" /></template>
                        <!-- That rebuild is the Sandbox tab's. The link names the block's mark, not the tab: landing on a mark
                             opens Advanced, and a Simple overview does not draw the block at all. -->
                        <template v-if="route === `checkout`" #default>
                            <RouterLink
                                :to="here(page.sandboxSettings(undefined, { hash: settingHash(`overview-rebuild`) }))"
                                :class="ui.textButton({ flush: true }, `font-medium`)"
                                data-executor="checkout"
                                >{{ t(`sandbox.environmentCard.goToRebuild`) }}</RouterLink
                            >
                        </template>
                    </StepRow>
                    <!-- Compose owns the container: the edit to its file and Compose's redeploy, never the `ic` one-liner. -->
                    <ComposeRebuild
                        v-if="route === `compose` && pending"
                        :hash="pending.hash"
                        :content="pending.content"
                        :credentials-file="state?.composeCredentials"
                        :update="withUpdate"
                    />
                </template>
            </div>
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
