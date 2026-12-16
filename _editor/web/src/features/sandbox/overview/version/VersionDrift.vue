<script setup lang="ts">
import { machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { Button, Notice, Row, RowNote, type Tip } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, watchEffect } from "vue";
import {
    additiveRoutes,
    appBehind,
    comparedRouteCount,
    daemonBehind,
    daemonDrifted,
    driftedRoutes,
    driftScope,
    missingRoutes,
    unknownDaemonRoutes,
} from "../../../../client/sandbox/useDaemonRoutes";
import { driftAreas, type DriftGroup, driftGroups, kindTag } from "./driftReport";
import DriftChip from "./DriftChip.vue";
import { contractUncompiled, readContractFreshness, uncompiledRoutes } from "../../../../client/sandbox/contractFreshness";
import { useEnvironment } from "../../../../models/sandbox/environment/useEnvironment";
import RunCommand from "../../../../components/RunCommand.vue";
import { runSeveringDeviceCommand, useDevices, useHostHolding } from "../../../../models/sandbox/devices/useDevices";
import { useOperation } from "../../../../workbench/operations/operations";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { expectRestart } from "../../../../models/sandbox/live/sandboxRestart";
import ConnectDeviceHint from "../../../../parts/sandbox/ConnectDeviceHint.vue";
import { useT } from "@intentic/ui/i18n";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { daemonVersion } from "../../../../client/sandbox/daemon/useDaemonVersion";
import { pageIsUnreleased } from "./pageRelease";

// Checks the daemon's route surface against this app's contract, not version strings (SandboxUpdateCard); catches
// gaps a version compare misses (dev packages are all 0.0.0). A missing route names the daemon as older; a drifted
// payload only proves disagreement, so the title never guesses. Non-blocking: an old sandbox keeps working.
//
// ROWS OF THE VERSION CARD, NOT A CARD OF ITS OWN (2026-12-09). It was a group of its own under the version card, and the
// two argued: "Built from your checkout · up to date" over "Your sandbox hasn't picked up your latest changes", each
// with its own button and nothing saying which one fixes what. Both answer one question, whether the sandbox runs the
// code it should, so SandboxUpdateCard draws these rows first and drops its "up to date" while they show. The card's
// own heading stays the topic; the problem is this first row, with its fix at the row's edge.
//
// WHAT IT DRAWS IS ONE TITLE AND THEN THE FALLOUT, because "7 routes disagree" named the mechanism and nothing a reader
// could act on. The title names which side is behind; then one line per kind of gap ("Not available", "Small
// differences"), its parts as chips (DriftChip). A row per part with a badge each was the version before, and fifteen
// rows saying "may misbehave" fifteen times read as a wall. What a part is, what the gap costs and the dotted route
// names are a chip's popover.
//
// NO PARAGRAPH UNDER THE TITLE (2026-12-15). It said the title again at three lines' length ("You've changed code your
// sandbox hasn't rebuilt yet, so it's still running the old version. Refreshing this page won't help…") and then which
// machine the sandbox runs on, which the Restart button's hover already says. A line stays only where it adds what the
// title cannot: that a restart alone will not settle a fork, or that this page is the older side.
//
// EVERY SENTENCE HERE IS WRITTEN FOR SOMEONE WHO DID NOT BUILD THIS. No "contract", "route", "call", "daemon",
// "compiled" or "working tree" reaches the screen; those words made the first two versions of this card unreadable.
// And nothing here says RELOAD for what restarts the sandbox: to anyone with a browser open, reload is F5.

const {
    updateBeside = false,
    rebuilding = false,
    pageUnreleased = pageIsUnreleased(),
} = defineProps<{
    /** The card these rows stand in offers the update itself, so the line pointing at one is not drawn. */
    updateBeside?: boolean;
    /** A rebuild from the checkout is under way beside these rows. It ends by restarting the sandbox onto the code it
     *  just built, so it is this gap's fix already, and a second one offered over it would race it. */
    rebuilding?: boolean;
    /** This page is built from code no release holds (pageRelease.ts beside this card); its build says so unless a caller knows better. */
    pageUnreleased?: boolean;
}>();

const t = useT();

// Dev gets the restart button; a non-dev user is pointed at the update, which the same card offers.
const isDev = import.meta.env.DEV;
const { slug, localImage } = useEnvironment();
// A dev sandbox runs the code straight off the checkout, not out of the image: a restart picks a change up, a
// full image rebuild is not needed for one.
const restartCommand = computed(() => `sh _sandbox/sandbox/scripts/dev-restart.sh${slug.value === undefined ? `` : ` ${slug.value}`}`);

// The environment holding this sandbox's checkout, when it is a connected device: then the restart is a button here
// and the command below is only for a checkout nothing can reach. The checkout, not merely the machine — a PC reports
// this container through its Windows side too, and the restart is a `sh` line in a folder only one side has.
const running = useHostHolding(
    () => slug.value,
    () => localImage.value?.root,
);
const { devices } = useDevices({ poll: false });
const onlineDevices = computed(() => devices.value.filter((device) => device.hostId !== undefined && device.online === true));
// dev-restart.sh is a unix line whatever else is true, so a door that runs one itself is the first choice; a Windows
// door is still offered when it is the only one, since the daemon crosses into that PC's distro from there.
const unixDoors = computed(() => onlineDevices.value.filter((device) => device.platform !== `windows`));
// Which machine runs this sandbox is itself read off the daemon's fleet payload, so a daemon far enough behind to
// disagree about that payload answers "none" — and the one button that fixes it would vanish with the field it was
// gated on, exactly when this card is on screen. A single online machine is not a guess, so it is offered: the restart's
// argv names this sandbox's own slug on the far side, so a machine that doesn't hold it refuses rather than restarting
// something else. Two of them is a guess, and stays the printed command; two doors onto one PC (Windows and a distro
// on it) are one machine, and the distro's door is the one that can run the script.
const hostId = computed(
    () => running.value ?? (machinesOf(onlineDevices.value).length === 1 ? (unixDoors.value[0] ?? onlineDevices.value[0])?.hostId : undefined),
);
// The restart is this sandbox's, not this card's: kept in the operations ledger, so a reader who opens another section
// while it runs comes back to it still running (and the button still held), then to how it ended.
const restart = useOperation(`sandbox/dev-restart`);
const restarting = restart.busy;
const restarted = computed(() => restart.operation.value?.state === `done`);
const failed = computed(() => restart.failure.value);
// What the button does, on hover rather than as two lines under it. The note heads off the other button on the same
// card: "Rebuild from checkout" builds a whole new image and takes minutes, and this gap doesn't need it.
const restartTip = computed<Tip | undefined>(() =>
    hostId.value === undefined || restarting.value || restarted.value
        ? undefined
        : {
              title: t(`sandbox.sandboxBehindCard.restartTipTitle`),
              rows: [
                  { label: t(`sandbox.sandboxBehindCard.restartTipOn`), value: hostId.value },
                  { label: t(`sandbox.sandboxBehindCard.restartTipTakes`), value: t(`sandbox.sandboxBehindCard.restartTipAboutMinute`) },
                  { label: t(`sandbox.sandboxBehindCard.restartTipKeeps`), value: t(`sandbox.sandboxBehindCard.restartTipKeepsWhat`) },
              ],
              note: t(`sandbox.sandboxBehindCard.restartTipNote`),
          },
);
// A refusal (an older container with no checkout recorded, a device with commands switched off) hands the command
// back, since the button has just proved it cannot do this here.
const showCommand = computed(() => hostId.value === undefined || failed.value !== undefined);

const restartOnDevice = async (): Promise<void> => {
    const id = hostId.value;
    const sandbox = activeSandboxId.value;
    if (id === undefined || restarting.value) {
        return;
    }
    const what = t(`sandbox.sandboxBehindCard.restartingTheSandbox`);
    await restart.run({
        what,
        failed: (error) => noticeFrom(error, t(`sandbox.sandboxBehindCard.couldntRestart`), { tone: `warning` }),
        task: async () => {
            // The silence this causes is the restart, said so by every surface rather than read as a fault. Armed for
            // the whole run, since the machine can take the sandbox down before its answer arrives; once the ask went
            // through, the sandbox answering again is what ends it.
            const restartWork =
                sandbox === undefined
                    ? undefined
                    : {
                          sandbox,
                          id: `dev-rebuild` as const,
                          what,
                          quiet: { title: what, detail: t(`sandbox.sandboxBehindCard.restartingOn`, { hostId: id }) },
                      };
            const settle = restartWork === undefined ? undefined : expectRestart(restartWork);
            try {
                // Undefined is the expected ending: the container being restarted is the one answering this request.
                await runSeveringDeviceCommand(id, `dev-restart`);
                if (restartWork !== undefined) {
                    expectRestart({ ...restartWork, untilAnswered: true });
                }
            } finally {
                settle?.();
            }
        },
    });
};

// Asked only once something already disagrees: with the two sides level there is no cause to explain, and the answer
// costs the dev server a contract load.
watchEffect(() => {
    if (daemonBehind.value || daemonDrifted.value) {
        void readContractFreshness();
    }
});

// Each side lacking routes the other has: the two builds forked rather than one trailing the other, so neither "behind"
// nor "out of sync" is true and no single restart is the answer.
const forked = computed(() => daemonBehind.value && appBehind.value);

// A page built from unreleased code (pageRelease.ts beside this card) meeting a sandbox that runs a release: the page is ahead of every
// release there is, so "update your sandbox" points at an update that may not exist (Intentic OS's test VM serves the
// checkout's editor to whatever sandbox it opens, 2026-12-16) and the dev restart rebuilds only a dev sandbox. Named
// as what it is, with no fix offered: the parts listed arrive with the release made from this code.
const releasedSandbox = computed(() => {
    const version = daemonVersion.value;
    return version !== undefined && version !== DEV_VERSION ? version : undefined;
});
const pageAhead = computed(
    () => daemonBehind.value && !appBehind.value && !contractUncompiled.value && releasedSandbox.value !== undefined && pageUnreleased,
);

// Six diagnoses, most specific first. An uncompiled contract explains missing routes and drifted ones alike — the
// compiled copy the sandbox runs simply predates the edit — so it outranks the rest rather than being one more guess
// about which side is older.
const heading = computed(() => {
    if (contractUncompiled.value) {
        return t(`sandbox.sandboxBehindCard.headingUncompiled`);
    }
    if (forked.value) {
        return t(`sandbox.sandboxBehindCard.headingForked`);
    }
    if (pageAhead.value) {
        return t(`sandbox.sandboxBehindCard.headingPageUnreleased`);
    }
    if (daemonBehind.value) {
        return t(`sandbox.sandboxBehindCard.headingBehind`);
    }
    return driftScope.value === `wholesale` ? t(`sandbox.sandboxBehindCard.headingWholesale`) : t(`sandbox.sandboxBehindCard.headingPartial`);
});

// Named as its own clause rather than folded into the heading: a newer sandbox than tab is ordinary, and only worth
// saying once something else has proved the two disagree. Never on a fork, which says it better already. A flag rather
// than a sentence to append: the wholesale cause says it inside its own message, so no language has to be glued.
const leaning = computed(() => appBehind.value && !forked.value && !contractUncompiled.value);

// The line under the title, only for what the title cannot say: a fork no restart settles, or this page being the
// older side. Every other cause is the title itself.
const said = computed((): string | undefined => {
    if (contractUncompiled.value) {
        return undefined;
    }
    if (forked.value) {
        return t(`sandbox.sandboxBehindCard.causeForked`);
    }
    if (pageAhead.value) {
        return t(`sandbox.sandboxBehindCard.causePageUnreleased`, { version: releasedSandbox.value ?? `` });
    }
    return leaning.value ? t(`sandbox.sandboxBehindCard.appOlder`) : undefined;
});

// The restart, offered only while nothing else is already bringing the sandbox up to date, and only where it can: a
// sandbox running a release has no checkout to rebuild from.
const offerRestart = computed(() => isDev && hostId.value !== undefined && !rebuilding && !pageAhead.value);

// EVERY AREA AT ONCE IS NOT A LIST, IT IS A WALL. Past the wholesale threshold the drift reaches all forty-odd
// areas of the product, and forty chips indict the whole app for one cause. So the drifted line holds one sentence
// there instead of chips, and the other two kinds keep theirs.
const listed = computed(() => (driftScope.value === `wholesale` ? [] : driftedRoutes.value));
const groups = computed((): readonly (DriftGroup & { readonly note?: string })[] => {
    const found = driftGroups(
        driftAreas({ missing: missingRoutes.value, drifted: listed.value, additive: additiveRoutes.value, extra: unknownDaemonRoutes.value }),
    );
    if (driftScope.value !== `wholesale`) {
        return found;
    }
    // The drifted line keeps its place between the other two, holding the sentence instead of chips.
    const drifted = { kind: `drifted` as const, areas: [], note: t(`sandbox.sandboxBehindCard.wholesaleNote`) };
    return [...found.filter((group) => group.kind === `missing`), drifted, ...found.filter((group) => group.kind !== `missing`)];
});

// The bottom block holds only what is there to say: a restart done, a refusal, the printed command, the offer to
// connect, or (outside dev) where the fix lives, unless that fix is the offer on the same card. A restart under way is
// its button's own "Restarting…".
const hasFooter = computed(
    () =>
        !pageAhead.value &&
        (isDev ? (hostId.value !== undefined && restarted.value) || failed.value !== undefined || (showCommand.value && !rebuilding) : !updateBeside),
);
</script>

<template>
    <!-- Rows for the version card's group (SandboxUpdateCard), which also carries `data-drift-scope` for the compat tier. -->
    <template v-if="daemonBehind || daemonDrifted">
        <!-- THE PROBLEM AND ITS FIX ON ONE ROW. RESTART, NEVER "RELOAD": this rebuilds and restarts the whole sandbox out
             there. The cause stands under the title, before any list: a reader who misreads why is going to misread every
             chip under it. -->
        <Row icon="exclamation-triangle" tone="warning" indent data-version-drift>
            <!-- Wraps rather than taking a row title's ellipsis: a problem cut to "hasn't picked up your lates…" on a
                 phone says nothing, and no row beside this one has a height to keep. -->
            <template #title>{{ heading }}</template>
            <template v-if="offerRestart" #control>
                <Button
                    tier="accent"
                    :label="restarting ? t(`sandbox.sandboxBehindCard.restarting`) : t(`sandbox.sandboxBehindCard.restartSandbox`)"
                    size="small"
                    v-tooltip.top="restartTip"
                    :loading="restarting"
                    @click="void restartOnDevice()"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </template>
            <template v-if="said !== undefined" #below>
                <p class="text-xs text-muted">{{ said }}</p>
            </template>
        </Row>

        <!-- One line per kind of gap, its parts as chips: the kind is said once, not once per part. -->
        <RowNote v-for="group in groups" :key="group.kind" variant="block">
            <div class="flex flex-col gap-1.5 sm:flex-row sm:items-baseline sm:gap-3">
                <span class="shrink-0 text-xs text-muted sm:w-28">{{ kindTag(group.kind) }}</span>
                <span v-if="group.note !== undefined" class="text-xs">{{ group.note }}</span>
                <div v-else class="flex flex-wrap gap-1.5">
                    <DriftChip v-for="area in group.areas" :key="area.key" :area="area" />
                </div>
            </div>
        </RowNote>

        <RowNote v-if="hasFooter" variant="block">
            <div v-if="isDev" class="flex flex-col gap-2">
                <!-- Only once done: what the button does, before it's pressed, lives in its hover card. -->
                <p v-if="hostId && restarted" class="text-2xs text-subtle">{{ t(`sandbox.sandboxBehindCard.rebuiltOnReloadPage`, { hostId }) }}</p>
                <Notice v-if="failed" :of="failed" class="text-2xs" />
                <RunCommand
                    v-if="showCommand && !rebuilding"
                    :command="restartCommand"
                    :explanation="daemonDrifted && !failed ? t(`sandbox.sandboxBehindCard.stillHereRun`) : t(`sandbox.sandboxBehindCard.run`)"
                    :label="t(`sandbox.sandboxBehindCard.restartCommand`)"
                />
                <!-- Only where the button never had a chance: a refusal means the door is open and something else went wrong, which connecting a second time would not fix. -->
                <ConnectDeviceHint v-if="!hostId && !rebuilding" :slug="slug" :gains="t(`sandbox.sandboxBehindCard.restartBecomesButton`)" />
            </div>
            <p v-else-if="daemonDrifted" class="text-2xs text-subtle">{{ t(`sandbox.sandboxBehindCard.staysUpdateSandboxImage`) }}</p>
            <p v-else class="text-2xs text-subtle">{{ t(`sandbox.sandboxBehindCard.updateSandboxImage`) }}</p>
        </RowNote>
    </template>
</template>
