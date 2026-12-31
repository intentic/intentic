<script setup lang="ts">
import {
    Button,
    CopyButton,
    type IconName,
    Notice,
    RowGroup,
    RowNote,
    SectionHeader,
    StatusBadge,
    SurfaceGround,
    ui,
    useOsPreference,
} from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { computed, ref, useId, watchEffect } from "vue";
import ComposeRebuild from "../../environment/rebuild/ComposeRebuild.vue";
import DevRebuild from "../../environment/rebuild/DevRebuild.vue";
import HostedRebuild from "../../environment/rebuild/HostedRebuild.vue";
import HostRecreate from "../../../capabilities/connect/hosts/HostRecreate.vue";
import { SWAP } from "../../../capabilities/connect/hosts/sandboxSwap";
import { turnInFlight } from "../../../../models/agent-status/agentStatus-standing";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import HostedRollbackDialog from "./HostedRollbackDialog.vue";
import RunCommand from "../../../../components/RunCommand.vue";
import UpdateDownloadProgress from "../../../../parts/sandbox/UpdateDownloadProgress.vue";
import UpdateAutoStatus from "./UpdateAutoStatus.vue";
import UpdateAutoSwitch from "./UpdateAutoSwitch.vue";
import UpdateBrings from "./UpdateBrings.vue";
import UpdateComposeCommand from "./UpdateComposeCommand.vue";
import { useComposeOffer, useUpdateOffer } from "./composeOffer";
import UpdateRollbackPanel from "./UpdateRollbackPanel.vue";
import UpdateWhatsNew from "./UpdateWhatsNew.vue";
import { useAutoUpdate } from "./useAutoUpdate";
import { useUpdateBrings } from "./updateBrings";
import { useBackgroundDownload } from "./download/backgroundDownload";
import { type DownloadState, downloadPollMs, downloading } from "./download/updateDownload";
import { downloadPercent, downloadStep } from "../../../../models/sandbox/preparingUpdate";
import { updateCardPlan } from "./updateOutcome";
import { useSandboxVersion } from "../../../../models/sandbox/useSandboxVersion";
import { UPDATE_ACTION_ANCHOR } from "../../../../models/sandbox/updateAnchor";
import { REBUILD_ANCHOR } from "../../../../models/sandbox/environment/rebuildAnchor";
import { here, page } from "../../../../lib/routes/links";
import { apiClient } from "../../../../lib/useApi";
import { useStepLanding } from "../../../../workbench/hub/stepLanding";
import { operationAt, type RestartQuiet, useOperation } from "../../../../workbench/operations/operations";
import { daemonBehind, daemonDrifted, driftScope } from "../../../../client/sandbox/useDaemonRoutes";
import { pushesDomain } from "../../../../client/sandbox/daemon/runtimePushes";
import CheckoutFreshnessRow from "./CheckoutFreshnessRow.vue";
import VersionDrift from "./VersionDrift.vue";
import { useVersionNotices } from "./versionNotices";
import { useT } from "@intentic/ui/i18n";

// Update prompt on the sandbox hub. Updates run on the host, not the sandbox (no host Docker socket; see
// HostRecreate); a server-managed sandbox updates on its next deploy instead. Also shown with no update when there is
// something to say about the version that runs (what the machine last did about it, a release withdrawn after it
// shipped, a release skipped) or a way back to offer. The download is the machine's to do by itself, which the card
// only starts sooner and follows (updateDownload.ts), so once it is in, what the card offers is a half-minute restart.
// Which of its actions apply is decided in one place (updateOutcome.ts).
//
// AN UPDATE ON OFFER IS GOOD NEWS, AND IS DRAWN AS SOME. It used to be a wall: two full terminal walkthroughs (one of
// them for the secondary "download first"), the same cost sentence twice, three paragraphs of reassurance, the release
// notes as one run of large text, and the developer notes in a red box under a heading that called the whole update a
// danger. Now the offer is its own card, in reading order: what you get (the version, and the one it replaces), the one
// gold button that takes it (or, while the update downloads in the background, how far it has got), what it costs and
// keeps as three short facts, then what is new, beside all that on a card wide enough to hold both. Everything a reader
// might need but most never do (the command for a machine this page cannot reach, what developers must change, the way
// back) is one line that opens.
//
// AN APPROVED ENVIRONMENT WAITING FOR THE SAME RESTART GOES IN WITH IT (2026-12-25, useOneSwap.ts). It used to ask for a
// rebuild of its own on Environment while this card asked for an update, and whoever pressed one was asked for the other
// next. The gold button is the one swap that brings both, and the offer names what else it puts in.
// Whether the sandbox runs the code this page expects is this card's too: its first rows (VersionDrift.vue says why).

const t = useT();

// The card's own re-read of `system.info`, set below from the download it follows: often while one runs, never when
// nothing on the card can change by itself.
const poll = ref<number | false>(false);
const {
    installed,
    latest,
    updateAvailable,
    updateNotes,
    moreUpdateNotes,
    breakingNotes,
    updateStaged,
    stagedBehind,
    stagedPlan,
    preparing,
    info,
    slug,
    skipServed,
    skipVersion,
    localImage,
} = useSandboxVersion(poll);
const { cmdOs } = useOsPreference();

// A hosted sandbox has no host to run a command on: its restart replaces the machine's image via the platform,
// keeping any environment overlay, and its rollback is the platform's too, offered once it kept an image to go back to.
const { active } = useSandbox();
const hosted = computed(() => (active.value?.hosted ? active.value.id : undefined));
const composeOffer = useComposeOffer(() => hosted.value !== undefined);
// Both are the platform's, and it restarts or rolls back a machine it runs for the sandbox's owner alone
// (sandbox.routes.ts `ownedHostedMachine`): a maintainer pressing either was answered "sandbox not found". They are told
// whose press it is instead. A sandbox on somebody's own machine updates through that machine, which a maintainer reaches.
const { isOwner, canShip } = useTier();
const runSeat = useId();
// Every "update ready" link names the card's step by its anchor and lands on its button.
const step = ref<HTMLElement>();
useStepLanding(UPDATE_ACTION_ANCHOR, step);
// The restart is this sandbox's, not this card's: in the operations ledger, so the card opened again during the half
// minute the sandbox is down holds its button and keeps any refusal, and the ledger marks the hub row meanwhile.
const restartOp = useOperation(`sandbox/update/hosted-restart`);
const restarting = restartOp.busy;
const restartNotice = restartOp.failure;
// What the sandbox going quiet means, for every surface that isn't this card.
const RESTART_QUIET = computed((): RestartQuiet => ({
    title: t(`sandbox.sandboxUpdateCard.restartingOntoNewImage`),
    detail: t(`common.restartQuiet.detail`),
}));

const restartHosted = async (): Promise<void> => {
    const sandbox = hosted.value;
    if (sandbox === undefined || restarting.value) {
        return;
    }
    await restartOp.run({
        what: t(`sandbox.sandboxUpdateCard.restartingSandbox`),
        failed: t(`sandbox.sandboxUpdateCard.couldntRestart`),
        // Its end is this page reconnecting onto the new image, which says so by itself.
        quiet: true,
        // From the ask: the platform can take the sandbox down before this promise settles, and nothing here is told when.
        // A refused ask ends it; otherwise the sandbox's own return does.
        endsInRestart: { quiet: RESTART_QUIET.value, untilAnswered: true },
        task: async () => {
            await apiClient.sandbox.hostedRestart({ sandboxId: sandbox });
        },
    });
};

// Offered on every OS: recreate.ps1 takes -Rollback exactly as recreate.sh takes --rollback, and HostRecreate prints
// whichever the reader's OS spells.
const rollbackTo = computed(() => info.value?.previousImage);
const channel = computed(() => info.value?.channel);
// The machine said the version before its last swap is still parked and ready: a way back of its own, and the one
// thing on this card that stops being true with time, so it is held against the minute rather than the last reading.
const keptUntil = computed(() => info.value?.lastUpdate?.keepUntil);
const clock = useNow(true, 60_000);
const parkedReady = computed(() => keptUntil.value !== undefined && keptUntil.value > clock.value);
// Whether there is a way back from here at all: the platform's word for a hosted sandbox; for one on the owner's own,
// the image the last swap replaced or the version it parked, and a machine to run the rollback on.
const canRollBack = computed(() =>
    hosted.value === undefined
        ? (rollbackTo.value !== undefined || parkedReady.value) && slug.value !== undefined && composeOffer.value === undefined
        : active.value?.hosted?.canRollBack === true && isOwner.value,
);
// This page and the sandbox disagree about what the sandbox can do: the card's first rows, and its reason to show at all.
const drifting = computed(() => daemonBehind.value || daemonDrifted.value);
const isDev = import.meta.env.DEV;
// Checkout freshness read inside the dev container: distinguishes up-to-date, quick restart, and full image rebuild.
const checkout = computed(() => localImage.value?.checkout);
const checkoutStale = computed(() => checkout.value !== undefined && checkout.value.state !== `current`);
// What moved in a way only a new image carries. The rebuild ends in the restart the drift rows offer, so it is the one step.
const rebuildNeed = computed(() => (checkout.value?.state === `rebuild` ? checkout.value : undefined));
const plan = computed(() =>
    updateCardPlan({
        info: info.value,
        hosted: hosted.value !== undefined,
        canRollBack: canRollBack.value,
        skipServed: skipServed.value,
        now: clock.value,
    }),
);

// Going back is an escape hatch, not a suggestion: it sits behind a quiet "Having trouble?" the owner has to go
// looking for, and nothing on the card names it until they open that. Next to "Updated from … to …" a Roll back
// button reads as advice to take it. Only a withdrawn release says it up front (`plan.rollbackWhy`), since there the
// publisher itself says to leave it.
const rollbackOpen = ref(false);
const toggleRollback = (): void => {
    rollbackOpen.value = !rollbackOpen.value;
};
// The hosted lane's question, asked by the platform rather than a machine.
const hostedRollingBack = ref(false);
const openRollback = (): void => {
    if (hosted.value !== undefined) {
        hostedRollingBack.value = true;
        return;
    }
    rollbackOpen.value = true;
};

// The owner's "not this one", and taking it back. A setting written in a moment, whose end shows in the card itself;
// in the ledger so a refusal is still there when the card is opened again, and a second press waits for the first.
const skipOp = useOperation(`sandbox/update/skip`);
const skipNotice = skipOp.failure;
const skip = async (version: string | null): Promise<void> => {
    await skipOp.run({
        what: version === null ? t(`sandbox.sandboxUpdateCard.showItAgain`) : t(`sandbox.sandboxUpdateCard.skipThisVersion`),
        failed: version === null ? t(`sandbox.sandboxUpdateCard.couldntShowAgain`) : t(`sandbox.sandboxUpdateCard.couldntSkip`),
        quiet: true,
        task: () => skipVersion(version),
    });
};

const { supportNotice, withdrawnNotice, newsNotice } = useVersionNotices(plan, { openRollback, skip });

// Recreating interrupts any turn in flight; resume-after-restart is off by default, so it costs the run.
const { fleet } = useAgents();
const midTurn = computed(() => fleet.value.filter(turnInFlight).length);

// The files the downloaded build converts on its first boot, read off its own pre-flight; empty when it converts none.
const convertedFiles = computed(() => stagedPlan.value?.steps ?? []);

// The downloaded build's pre-flight refuses this sandbox's files, so the swap would stop before touching anything:
// the update is not offered, and the refusal says why.
const offer = useUpdateOffer(() => hosted.value !== undefined);
const planRefused = computed(() => offer.value.planRefused);

// The update is actually on offer from this card right now: the offer's own card, rather than the quiet group.
const offering = computed(() => offer.value.offering);
// The previous version stays parked for a day only where `ic` does the swap: not hosted, under a deploy or under Compose.
const throughIc = computed(() => offer.value.throughIc);
// UPDATES THAT TAKE THEMSELVES. Where the daemon can (self-hosted, through the machine's ic; hosted,
// through the platform), a ready update waits for a quiet moment and installs by itself (UpdateAutoStatus says when, and
// what it waits for); the gold button stays, as "Update now", for whoever would rather not wait. The switch says whether
// it does any of that.
const { auto, served: autoServed } = useAutoUpdate();
const autoOn = computed(() => auto.value?.enabled === true);
const autoPaused = computed(() => autoOn.value && auto.value?.pausedUntil !== undefined && auto.value.pausedUntil > Date.now());
const retryLabel = computed(() =>
    plan.value.retry ? t(`sandbox.sandboxUpdateCard.tryAgain`) : autoOn.value && updateStaged.value ? t(`sandbox.autoUpdate.updateNow`) : undefined,
);

// What goes in beside the release, and what would be left behind by it.
const { recipe, hash: recipeHash, names: bringsNames, adds, asking, waiting, credentialsFile } = useUpdateBrings();
// The container being swapped, wherever it was pressed. What is only true before the press goes while it runs: that the
// update is ready, that a change could still join it, when it would install by itself, and which agents to wait for.
const swap = computed(() => (slug.value === undefined ? undefined : operationAt(SWAP(slug.value))));
const swapping = computed(() => swap.value?.state === `running`);
const askingHere = computed(() => asking.value && canShip.value && !swapping.value);

// What is new takes the card's right half on a wide card, so the offer lays itself out by whether there is any.
const hasNotes = computed(() => updateNotes.value.length > 0);

// WHAT TAKING IT COSTS AND KEEPS, as three facts short enough to read at a glance beside the button; the sentence each
// one stands for is on hover. Nothing here promises the machine goes back by itself.
interface Fact {
    readonly icon: IconName;
    readonly label: string;
    readonly tip: string;
}
const facts = computed((): Fact[] => {
    const downtimeTip = hosted.value
        ? t(`sandbox.sandboxUpdateCard.restartToUpdatePlatform`)
        : updateStaged.value && recipe.value === undefined
          ? t(`capabilities.hostRecreate.costRestartOnlyShort`)
          : t(`capabilities.hostRecreate.costBuildThenRestartShort`);
    return [
        { icon: `clock` as const, label: t(`sandbox.sandboxUpdateCard.factDowntime`), tip: downtimeTip },
        { icon: `shield`, label: t(`sandbox.sandboxUpdateCard.factFilesStay`), tip: t(`sandbox.sandboxUpdateCard.filesStay`) },
        ...(throughIc.value
            ? [{ icon: `undo` as const, label: t(`sandbox.sandboxUpdateCard.factUndo`), tip: t(`sandbox.sandboxUpdateCard.previousStaysReady`) }]
            : []),
    ];
});

// THE DOWNLOAD IS NOT A BUTTON. The machine that runs this sandbox downloads its next update by itself, and the session
// asks it to start now rather than within the next few hours (backgroundDownload.ts). While it runs, its progress stands
// where the buttons do; once it is in, the gold button is a half-minute restart. Only where `ic` swaps the sandbox.
const downloadsHere = computed(() => offering.value && throughIc.value && slug.value !== undefined);
const { starting } = useBackgroundDownload(() => (downloadsHere.value ? slug.value : undefined));
const download = computed((): DownloadState => ({
    offered: downloadsHere.value,
    staged: updateStaged.value,
    preparing: preparing.value,
    starting: starting.value,
}));
const isDownloading = computed(() => downloading(download.value));
const offerStanding = computed(() => {
    // A rollback or a rebuild swaps it too, and neither is this update.
    if (swapping.value && swap.value?.progress?.run?.verb === `update`) {
        return t(`sandbox.sandboxUpdateCard.updateRunning`);
    }
    if (updateStaged.value) {
        return t(`sandbox.sandboxUpdateCard.updateReady`);
    }
    return isDownloading.value ? t(`sandbox.sandboxUpdateCard.updateDownloading`) : t(`sandbox.sandboxUpdateCard.updateAvailable`);
});
// The daemon's own word on what it pushes: a download starting or ending reaches this card as it happens where it does.
watchEffect(() => {
    poll.value = downloadPollMs(download.value, pushesDomain(`update-download`));
});

// The quiet group's heading, for everything that is not an offer.
const quietHeading = computed(() => {
    // A checkout-built sandbox has no update on offer here at all: what it runs comes from a working tree, and the
    // published release below is named as what it would be traded for.
    if (localImage.value !== undefined) {
        return t(`sandbox.sandboxUpdateCard.builtFromCheckout`);
    }
    return planRefused.value ? t(`sandbox.sandboxUpdateCard.updateHeldBack`) : t(`sandbox.sandboxUpdateCard.sandboxImage`);
});

// Whether the checkout rebuild is still going, which the group's badge says instead of "up to date" over a card rebuilding.
const rebuilding = ref(false);
// "Having trouble?" joins the checkout rebuild's row when nothing would sit between them at the group's foot.
const troubleBesideRebuild = computed(
    () => canRollBack.value && !plan.value.rollbackWhy && localImage.value !== undefined && !updateAvailable.value,
);
// The foot's own "Having trouble?": wherever the way back is offered and nothing else already opens it.
const troubleAtFoot = computed(() => canRollBack.value && !plan.value.rollbackWhy && !troubleBesideRebuild.value);
// The way back, open: only while there is one, however it was opened.
const rollbackShown = computed(() => canRollBack.value && rollbackOpen.value);
// Whether the quiet group has anything to say under its heading. A sandbox that only shows its switch draws no empty block,
// and "Having trouble?" sits in the heading's row beside the badge, so it never earns a block of its own either.
const quietBody = computed(
    () =>
        autoPaused.value ||
        supportNotice.value !== undefined ||
        withdrawnNotice.value !== undefined ||
        newsNotice.value !== undefined ||
        plan.value.skipped !== undefined ||
        skipNotice.value !== undefined ||
        (slug.value !== undefined && localImage.value !== undefined) ||
        planRefused.value ||
        rollbackShown.value,
);
// The developer notes, the stored-file conversions, the switch for updates that take themselves and the way back: the
// offer's foot, below what is new. The switch is a standing choice about every update rather than a step in taking this
// one, so it shares the foot's last line with "Having trouble?" instead of a line of its own under the button.
const finePrint = computed(
    () =>
        autoServed.value ||
        breakingNotes.value.length > 0 ||
        convertedFiles.value.length > 0 ||
        stagedPlan.value?.downgrade === true ||
        troubleAtFoot.value ||
        rollbackShown.value,
);
</script>

<template>
    <!-- data-drift-scope is read by the compat tier (_tools/e2e/compat), which fails a deploy on a wholesale disagreement. -->
    <div v-if="plan.visible || drifting || localImage !== undefined || supportNotice" :data-drift-scope="drifting ? driftScope : undefined">
        <!-- THE OFFER. Its own card, lit from one corner with a gold hairline along its top: the one piece of good news
             on this page, and the reading order is the order of the decision. -->
        <section
            v-if="offering"
            class="@container/update ui-card relative isolate flex min-w-0 flex-col overflow-hidden p-0"
            :aria-label="t(`sandbox.sandboxUpdateCard.updateAvailable`)"
        >
            <div aria-hidden="true" class="pointer-events-none absolute -right-24 -top-36 -z-10 h-80 w-80 rounded-full bg-primary-500/15 blur-3xl" />
            <div
                aria-hidden="true"
                class="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-primary-500/60 to-transparent"
            />

            <!-- What there is to know about the version that runs, before what there is to take: across the whole card. A
                 sandbox older than this page is the first of it, and the offer under it is its fix. -->
            <div
                v-if="drifting || supportNotice || withdrawnNotice || newsNotice || skipNotice"
                class="flex flex-col gap-3 px-4 pt-4 @md/update:px-6 @md/update:pt-6"
            >
                <SurfaceGround v-if="drifting">
                    <RowGroup><VersionDrift v-if="drifting" update-beside /></RowGroup>
                </SurfaceGround>
                <Notice v-if="supportNotice" :of="supportNotice" data-support-ending />
                <Notice v-if="withdrawnNotice" :of="withdrawnNotice" />
                <div v-if="newsNotice" class="flex flex-col gap-1.5">
                    <Notice :of="newsNotice" />
                    <!-- A path on the machine that runs the sandbox, for whoever is sitting at it. -->
                    <p v-if="plan.news?.log" class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
                        <span class="shrink-0">{{ t(`sandbox.sandboxUpdateCard.fullLogOnMachine`) }}</span>
                        <span class="min-w-0 truncate font-mono">{{ plan.news.log }}</span>
                        <CopyButton :text="plan.news.log" />
                    </p>
                </div>
                <Notice v-if="skipNotice" :of="skipNotice" />
            </div>

            <!-- THE DECISION BESIDE WHAT IS IN IT. Narrow, one column: the version, the button, what is new. From @xl the
                 version and the button share a row; from @4xl, when there is anything new, the decision is a column of
                 its own on the left and what is new takes the rest, so neither leaves the other half of the card empty. -->
            <div class="flex flex-col @4xl/update:flex-row">
                <div class="flex min-w-0 flex-col gap-5 p-4 @md/update:p-6" :class="hasNotes ? `@4xl/update:w-96 @4xl/update:shrink-0` : `@4xl/update:flex-1`">
                    <div
                        class="flex min-w-0 flex-col gap-5 @xl/update:flex-row @xl/update:items-start @xl/update:justify-between @xl/update:gap-8"
                        :class="hasNotes && `@4xl/update:flex-col @4xl/update:justify-start @4xl/update:gap-5`"
                    >
                        <!-- WHAT YOU GET: the version, and the one it replaces. -->
                        <header class="flex min-w-0 flex-col gap-1">
                            <!-- The card's eyebrow is the kit's header over the offer: a ready update heads itself in the done state's ink. -->
                            <SectionHeader
                                density="dense"
                                :tone="updateStaged && !swapping ? `success` : `neutral`"
                                :label="offerStanding"
                            >
                                <template v-if="updateStaged && !swapping" #mark><Icon name="check-circle" class="text-2xs text-success" aria-hidden="true" /></template>
                            </SectionHeader>
                            <h2 class="text-xl font-semibold leading-tight tracking-tight text-content [overflow-wrap:anywhere]">
                                {{ t(`sandbox.sandboxUpdateCard.offerTitle`, { version: latest }) }}
                            </h2>
                            <p v-if="installed" class="text-xs text-muted [overflow-wrap:anywhere]">{{ t(`sandbox.sandboxUpdateCard.runsVersion`, { version: installed }) }}</p>
                            <UpdateBrings v-if="recipe || askingHere" class="pt-3" :brings="recipe !== undefined" :adds="adds" :asking="askingHere" />
                        </header>

                        <!-- THE STEP: the button, then what it costs and keeps. The switcher's update row points at this block
                             by id and focuses the first button in it, which is the gold one. -->
                        <div
                            :id="UPDATE_ACTION_ANCHOR"
                            ref="step"
                            tabindex="-1"
                            class="flex min-w-0 flex-col gap-3.5 outline-none @xl/update:max-w-72 @xl/update:shrink-0"
                            :class="hasNotes && `@4xl/update:max-w-none`"
                        >
                            <!-- The file that builds the approved recipe pulls the release as it does, so it stands for both. -->
                            <ComposeRebuild
                                v-if="composeOffer === `known` && recipe"
                                :hash="recipe.hash"
                                :content="recipe.content"
                                :credentials-file="credentialsFile"
                                update
                            />
                            <UpdateComposeCommand v-else-if="composeOffer" :offer="composeOffer" />
                            <template v-else-if="hosted">
                                <!-- Own block so the column's stretch doesn't draw the button at full width. -->
                                <!-- A plain restart leaves the approved recipe behind; its build is on the release, so it is the update. -->
                                <HostedRebuild v-if="isOwner && recipe" :sandbox-id="hosted" :hash="recipe.hash" :content="recipe.content" update gilded />
                                <div v-else-if="isOwner">
                                    <Button
                                        :label="autoOn ? t(`sandbox.autoUpdate.updateNow`) : t(`sandbox.sandboxUpdateCard.restartUpdate`)"
                                        tier="loud"
                                        gilded
                                        :loading="restarting"
                                        @click="restartHosted"
                                    >
                                        <template #icon><Icon name="arrow-circle-up" /></template>
                                    </Button>
                                </div>
                                <p v-else class="text-xs text-muted">{{ t(`sandbox.sandboxUpdateCard.ownerRestartsHosted`) }}</p>
                                <Notice v-if="restartNotice" :of="restartNotice" />
                            </template>
                            <!-- Downloaded already, the gold button is the restart; otherwise it downloads, builds and restarts.
                                 While the download runs there is nothing to press, and its progress is drawn under this row. -->
                            <HostRecreate v-else-if="slug && !isDownloading" :slug="slug" :hash="recipeHash" action="Update" :ready="updateStaged" :brings="bringsNames" gilded bare keeps-said :label="retryLabel" :version="latest" :output-to="`#${runSeat}`" />

                            <!-- In a row under the button while it has the card's width; a short list once it is a column. -->
                            <ul class="flex flex-wrap gap-x-5 gap-y-1.5 @xl/update:flex-col">
                                <li v-for="fact in facts" :key="fact.icon" v-tooltip.top="fact.tip" class="flex items-center gap-1.5 text-2xs text-muted">
                                    <Icon :name="fact.icon" class="shrink-0 text-subtle" aria-hidden="true" />{{ fact.label }}
                                    <!-- The sentence behind the fact, for a reader who never hovers. -->
                                    <span class="sr-only">{{ fact.tip }}</span>
                                </li>
                            </ul>
                        </div>
                    </div>

                    <!-- What the button set running (log, outcome, folded command), across the decision's width rather than its button's column. -->
                    <div :id="runSeat" class="flex min-w-0 flex-col gap-3 [&:not(:has(*))]:hidden" />
                    <!-- WHERE IT STANDS, under the row rather than squeezed into the button's side of it: the download the
                         card turns to the restart by itself once it is in, and, when updates take themselves, when this one
                         will and what it is politely waiting for. -->
                    <UpdateDownloadProgress v-if="isDownloading" class="rounded-lg border border-line-subtle bg-canvas/40 p-3.5" :step="downloadStep(preparing)" :percent="downloadPercent(preparing)" :version="latest" />
                    <UpdateAutoStatus v-if="!swapping && ((throughIc && (isDownloading || slug)) || hosted)" :downloading="isDownloading" />
                    <!-- Only the restart costs a turn, and only a press starts one: never said under a download that interrupts
                         nothing, nor when the update takes itself, which lists the agents it waits for and never cuts them. -->
                    <p v-if="midTurn > 0 && !isDownloading && !autoOn && !swapping" class="flex items-start gap-1.5 text-2xs text-warning">
                        <Icon name="exclamation-triangle" class="shrink-0" aria-hidden="true" />
                        <span>
                            {{ t(`sandbox.sandboxUpdateCard.midTurnRestart`, { count: midTurn }, midTurn) }}
                            {{ t(`sandbox.sandboxUpdateCard.waitFleetToSettle`) }}
                        </span>
                    </p>
                    <!-- A staged update a newer release overtook; still worth saying, since applying now hands over the older image. -->
                    <p v-if="stagedBehind" class="text-2xs text-muted">
                        {{ t(`sandbox.sandboxUpdateCard.alreadyDownloadedHereReleased`, { stagedBehind, latest }) }}
                    </p>
                </div>

                <!-- WHAT IS NEW, for whoever weighs it: beside the decision on a wide card, under it otherwise, never in the
                     way of the button. -->
                <UpdateWhatsNew
                    v-if="hasNotes"
                    :notes="updateNotes"
                    :more="moreUpdateNotes"
                    class="min-w-0 flex-1 border-t border-line-subtle p-4 @md/update:p-6 @4xl/update:border-l @4xl/update:border-t-0"
                />
            </div>

            <!-- THE FINE PRINT: each a line that opens. The developer notes gate nothing and are for whoever builds on
                 the sandbox's API or config, so they are named, counted and folded, not painted as a danger. -->
            <div v-if="finePrint" class="flex flex-col gap-3 border-t border-line-subtle px-4 py-4 @md/update:px-6">
                <details v-if="convertedFiles.length > 0" class="group">
                    <summary :class="ui.textButton({ tone: `quiet` }, `w-full list-none [&::-webkit-details-marker]:hidden`)">
                        <Icon name="file-edit" class="shrink-0 text-subtle" aria-hidden="true" />
                        <span class="flex-1">{{
                            t(`sandbox.sandboxUpdateCard.updateConvertsStoredFiles`, { count: convertedFiles.length }, convertedFiles.length)
                        }}</span>
                        <Icon name="chevron-right" class="shrink-0 text-subtle transition-transform group-open:rotate-90" aria-hidden="true" />
                    </summary>
                    <div class="flex flex-col gap-1.5 pb-1 pl-6 pt-1">
                        <ul class="flex flex-col gap-1">
                            <li v-for="step in convertedFiles" :key="`${step.document}:${step.change}`" class="text-2xs text-muted">
                                <span class="font-mono text-content">{{ step.document }}</span
                                >: {{ step.change }}
                            </li>
                        </ul>
                        <p class="text-2xs text-subtle">{{ t(`sandbox.sandboxUpdateCard.convertedFilesKeptAside`) }}</p>
                    </div>
                </details>
                <p v-if="stagedPlan?.downgrade" class="text-2xs text-muted">
                    {{ t(`sandbox.sandboxUpdateCard.newerVersionConvertedTheseFiles`) }}
                </p>
                <details v-if="breakingNotes.length > 0" class="group">
                    <summary :class="ui.textButton({ tone: `quiet` }, `w-full list-none [&::-webkit-details-marker]:hidden`)">
                        <Icon name="code" class="shrink-0 text-warning" aria-hidden="true" />
                        <span class="flex-1">{{
                            t(`sandbox.sandboxUpdateCard.developerChanges`, { count: breakingNotes.length }, breakingNotes.length)
                        }}</span>
                        <Icon name="chevron-right" class="shrink-0 text-subtle transition-transform group-open:rotate-90" aria-hidden="true" />
                    </summary>
                    <div class="flex flex-col gap-2.5 pb-1 pl-6 pt-1">
                        <p class="text-2xs text-muted">
                            {{ t(`sandbox.sandboxUpdateCard.developerChangesLead`) }}
                            <a href="https://intentic.dev/docs/updates/" target="_blank" rel="noopener" :class="ui.textButton({ inline: true })">{{
                                t(`sandbox.sandboxUpdateCard.whatUpdatesNeverBreak`)
                            }}</a
                            >.
                        </p>
                        <ul class="flex flex-col gap-1.5">
                            <li v-for="note in breakingNotes" :key="note" class="flex gap-2 text-2xs text-content">
                                <span :class="ui.dot({ tone: `warning`, size: `xs` }, `mt-1.5`)" aria-hidden="true" />
                                <span>{{ note }}</span>
                            </li>
                        </ul>
                    </div>
                </details>
                <div v-if="autoServed || troubleAtFoot" class="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div class="min-w-0"><UpdateAutoSwitch /></div>
                    <!-- The way back, tucked away: there for whoever comes looking and never pitched to whoever doesn't. -->
                    <button
                        v-if="troubleAtFoot"
                        type="button"
                        :class="ui.textButton({ tone: `subtle`, size: `xs` }, `ml-auto`)"
                        :aria-expanded="rollbackOpen"
                        @click="toggleRollback"
                    >
                        {{ t(`sandbox.sandboxUpdateCard.havingTrouble`) }}
                    </button>
                </div>
                <UpdateRollbackPanel
                    v-if="rollbackShown"
                    :ready-until="plan.news?.ready"
                    :mid-turn="midTurn"
                    :hosted="hosted !== undefined"
                    :slug="slug"
                    @hosted-rollback="hostedRollingBack = true"
                />
            </div>
        </section>

        <!-- NO OFFER: the version that runs, and what there is to know or do about it, as a quiet group like the rest of the page. -->
        <RowGroup v-else :label="quietHeading">
            <template #actions>
                <div class="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                    <!-- The way back, tucked away in the heading's row: there for whoever comes looking, never a row of its own. -->
                    <button
                        v-if="troubleAtFoot"
                        type="button"
                        :class="ui.textButton({ tone: `subtle`, size: `xs` })"
                        :aria-expanded="rollbackOpen"
                        @click="toggleRollback"
                    >
                        {{ t(`sandbox.sandboxUpdateCard.havingTrouble`) }}
                    </button>
                    <StatusBadge v-if="plan.withdrawn" variant="warning" :label="t(`sandbox.sandboxUpdateCard.withdrawnBadge`)" />
                    <!-- Neutral on a checkout-built sandbox: the two versions still differ and the badge still says so, but an
                         amber "take this" on a card telling you not to would be the card arguing with itself. -->
                    <StatusBadge
                        v-if="updateAvailable"
                        :variant="localImage ? `neutral` : `warning`"
                        :label="`${installed ?? '?'} → ${latest}`"
                        verbatim
                    />
                    <StatusBadge v-else-if="rebuilding" variant="info" icon="spinner" spin :label="t(`sandbox.sandboxUpdateCard.rebuildingBadge`)" />
                    <StatusBadge v-else-if="plan.skipped" variant="neutral" :label="t(`sandbox.sandboxUpdateCard.skippedBadge`)" />
                    <!-- Nothing newer, and still not all in: that step is Environment's, so the badge says it as that card does and leads there. -->
                    <RouterLink
                        v-else-if="waiting && !localImage"
                        :to="here(page.sandboxSettings(`environment`, { hash: REBUILD_ANCHOR }))"
                        class="rounded-full"
                        data-pending-environment
                    >
                        <StatusBadge v-bind="waiting" />
                    </RouterLink>
                    <StatusBadge v-else-if="checkout?.state === `rebuild`" variant="warning" :label="t(`sandbox.checkoutFreshness.rebuildBadge`)" />
                    <StatusBadge v-else-if="checkout?.state === `restart` && !drifting" variant="warning" :label="t(`sandbox.checkoutFreshness.restartBadge`)" />
                    <!-- Never "up to date" over a first row saying the sandbox has not caught up (VersionDrift or CheckoutFreshnessRow). -->
                    <StatusBadge v-else-if="channel === `stable` && !plan.withdrawn && !drifting && !checkoutStale" variant="success" :label="t(`shared.upToDate`)" />
                    <StatusBadge v-else-if="channel && !plan.withdrawn && !drifting && !checkoutStale" variant="neutral" :label="channel" />
                </div>
            </template>

            <!-- First: the most urgent answer. A rebuild under way below ends in the restart that fixes it, so none is offered twice. -->
            <VersionDrift v-if="drifting" :rebuilding="rebuilding" :rebuild-needed="rebuildNeed !== undefined" />
            <!-- The same restart as the drift rows', so only where those are not offering it. -->
            <CheckoutFreshnessRow
                v-if="checkout?.state === `restart` && !rebuilding && !(drifting && isDev)"
                :checkout="checkout"
                :slug="slug"
                :root="localImage?.root"
            />
            <RowNote v-if="quietBody" variant="block">
                <div class="flex flex-col gap-4">
                    <!-- What an update that takes itself says with nothing on offer: a pause the owner can lift, and the restart
                         that earlier updates left something for. -->
                    <UpdateAutoStatus v-if="autoPaused || auto?.waits" />
                    <!-- What there is to know about the version that runs, before what there is to do. -->
                    <Notice v-if="supportNotice" :of="supportNotice" data-support-ending />
                    <Notice v-if="withdrawnNotice" :of="withdrawnNotice" />
                    <div v-if="newsNotice" class="flex flex-col gap-1.5">
                        <Notice :of="newsNotice" />
                        <p v-if="plan.news?.log" class="flex min-w-0 items-center gap-1.5 text-2xs text-subtle">
                            <span class="shrink-0">{{ t(`sandbox.sandboxUpdateCard.fullLogOnMachine`) }}</span>
                            <span class="min-w-0 truncate font-mono">{{ plan.news.log }}</span>
                            <CopyButton :text="plan.news.log" />
                        </p>
                    </div>
                    <p v-if="plan.skipped" class="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                        <span>{{ t(`sandbox.sandboxUpdateCard.skippedLine`, { version: plan.skipped }) }}</span>
                        <button type="button" :class="ui.textButton({ tone: `quiet` })" @click="skip(null)">
                            {{ t(`sandbox.sandboxUpdateCard.showItAgain`) }}
                        </button>
                    </p>
                    <Notice v-if="skipNotice" :of="skipNotice" />

                    <div v-if="slug && (localImage || planRefused)" :id="UPDATE_ACTION_ANCHOR" ref="step" tabindex="-1" data-setting="overview-rebuild" class="flex flex-col gap-2 outline-none">
                        <!-- A sandbox on a checkout-built base is not updated from the registry: a pull would REPLACE its image with a published build, not refresh it. -->
                        <template v-if="localImage">
                            <!-- "Having trouble?" rides with the rebuild: beside its button, then on the progress's action row
                                 once something is wrong or the run has ended (a build going well has nothing to roll back from). -->
                            <DevRebuild
                                v-model:rebuilding="rebuilding"
                                class="min-w-0"
                                :slug="slug"
                                :base="localImage.base"
                                :root="localImage.root"
                                :need="rebuildNeed"
                            >
                                <template v-if="troubleBesideRebuild" #trouble>
                                    <button
                                        type="button"
                                        :class="ui.textButton({ tone: `subtle`, size: `xs` })"
                                        :aria-expanded="rollbackOpen"
                                        @click="toggleRollback"
                                    >
                                        {{ t(`sandbox.sandboxUpdateCard.havingTrouble`) }}
                                    </button>
                                </template>
                            </DevRebuild>
                            <!-- A command, not a button: taking the published image throws away what a checkout built, which is a thing to mean rather than to click. -->
                            <template v-if="updateAvailable">
                                <p class="text-2xs text-subtle">{{ t(`sandbox.sandboxUpdateCard.publishedNewerThanWhat`, { latest }) }}</p>
                                <!-- ic's own spelling, the same in either shell; no one-liner carries --force. -->
                                <RunCommand
                                    :command="`ic sandbox update ${slug} --force`"
                                    :os="cmdOs"
                                    :label="t(`sandbox.sandboxUpdateCard.takePublishedImageInstead`)"
                                />
                            </template>
                        </template>
                        <!-- Held back by its own pre-flight: not offered, and skipping it is the one thing left to decide. -->
                        <template v-else>
                            <p class="text-2xs text-subtle">{{ t(`sandbox.sandboxUpdateCard.notOfferedUntilFixed`) }}</p>
                            <button v-if="skipServed && latest" type="button" :class="ui.textButton({ tone: `quiet` })" @click="skip(latest)">
                                {{ t(`sandbox.sandboxUpdateCard.skipThisVersion`) }}
                            </button>
                        </template>
                    </div>

                    <!-- The downloaded build's pre-flight over this sandbox's own files: a refusal is said before anyone takes it. -->
                    <Notice v-if="planRefused" tone="danger">
                        <p class="font-medium">{{ t(`sandbox.sandboxUpdateCard.updateWouldStopBeforeTouching`) }}</p>
                        <ul class="mt-1.5 flex flex-col gap-1">
                            <li v-for="failure in stagedPlan?.failures ?? []" :key="failure.document" class="text-2xs text-content">
                                <span class="font-mono">{{ failure.document }}</span
                                >: {{ failure.detail }}
                            </li>
                        </ul>
                    </Notice>

                    <!-- The way back, opened from "Having trouble?" in the heading's row or, for a withdrawn release, from its notice. -->
                    <UpdateRollbackPanel
                        v-if="rollbackShown"
                        :ready-until="plan.news?.ready"
                        :mid-turn="midTurn"
                        :hosted="hosted !== undefined"
                        :slug="slug"
                        @hosted-rollback="hostedRollingBack = true"
                    />
                </div>
            </RowNote>
            <UpdateAutoSwitch row />
        </RowGroup>

        <HostedRollbackDialog :sandbox="hostedRollingBack ? active : undefined" @close="hostedRollingBack = false" />
    </div>
</template>
