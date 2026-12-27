<script setup lang="ts">
import { Notice, Row, RowNote } from "@intentic/ui";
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
import { useT } from "@intentic/ui/i18n";
import { DEV_VERSION } from "@intentic/sandbox-contract/state/versions";
import { daemonVersion } from "../../../../client/sandbox/daemon/useDaemonVersion";
import { useDevRestart } from "./devRestart";
import { pageIsUnreleased } from "./pageRelease";
import RestartControl from "./RestartControl.vue";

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
    rebuildNeeded = false,
} = defineProps<{
    /** The card these rows stand in offers the update itself, so the line pointing at one is not drawn. */
    updateBeside?: boolean;
    /** A rebuild from the checkout is under way beside these rows. It ends by restarting the sandbox onto the code it
     *  just built, so it is this gap's fix already, and a second one offered over it would race it. */
    rebuilding?: boolean;
    /** The rebuild offered under these rows is the step to take, and it ends in this restart: the restart is then only the
     *  quicker press beside it, and never a second command to copy. */
    rebuildNeeded?: boolean;
}>();

const t = useT();

// Dev gets the restart button; a non-dev user is pointed at the update, which the same card offers.
const isDev = import.meta.env.DEV;
const { slug, localImage } = useEnvironment();
const restart = useDevRestart(
    () => slug.value,
    () => localImage.value?.root,
);
const { hostId, reading, failed } = restart;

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
    () => daemonBehind.value && !appBehind.value && !contractUncompiled.value && releasedSandbox.value !== undefined && pageIsUnreleased(),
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
const offerRestart = computed(
    () => isDev && !rebuilding && !pageAhead.value && (!rebuildNeeded || hostId.value !== undefined || reading.value),
);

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

// Outside dev, where the fix lives, unless that fix is the offer on the same card.
const pointsAtUpdate = computed(() => !isDev && !pageAhead.value && !updateBeside);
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
            <template v-if="offerRestart" #control><RestartControl :restart="restart" :lit="!rebuildNeeded" /></template>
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

        <RowNote v-if="offerRestart && failed" variant="block"><Notice :of="failed" class="text-2xs" /></RowNote>
        <RowNote v-if="pointsAtUpdate" variant="block">
            <p class="text-2xs text-subtle">
                {{ daemonDrifted ? t(`sandbox.sandboxBehindCard.staysUpdateSandboxImage`) : t(`sandbox.sandboxBehindCard.updateSandboxImage`) }}
            </p>
        </RowNote>
    </template>
</template>
