<!-- THE WORKSPACE RAIL'S TEMPORARY GROUP: the processes the desktop app runs for or beside this workspace (sign-in, this
     PC's setup, a sandbox's, a folder's, Docker, a recreate, a sync), on Home's rail and on a sandbox's (parts/processes/,
     models/processes/). Their pages are Home's, in the chat's place; from a sandbox's rail the press goes there. The
     sandbox Home is making has its own tile among the sandboxes (newSandbox/NewSandboxTile.vue), so its app run is not
     drawn twice, and a run this page holds itself is the page's own tile already. A sandbox Home's rail already has a tile
     for (`tiled`) carries its own runs on that tile while they work (processTiles.ts `foldedOnSandbox`), and its setup,
     once finished, is put away here rather than left as a "done" tile beside it: the sandbox's tile is marked ready
     instead, unless it is the one on screen.
     ON A SANDBOX'S RAIL THE NEW SANDBOX IS HERE TOO (2026-11-22): Home's rail has its tile among the sandboxes, but a reader
     who made one and went into another sandbox lost it, and with it any sign of how far it was, whether it asked them
     something or had stopped. So the sandbox rail leads this group with the same tile (NewSandboxTile.vue), whose press
     shows its page on Home, as every tile here does. -->
<script setup lang="ts">
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import NewSandboxTile from "../../features/home/newSandbox/NewSandboxTile.vue";
import { markReady, newSandbox, newSandboxTileShown, readNewSandbox } from "../../features/home/newSandbox/newSandbox";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { ADD_SANDBOX_HOME_PATH } from "../../models/sandbox/addSandbox";
import { useFaceProcesses } from "../../models/processes/faceProcesses";
import { processAskedBy, processOnHome } from "../../models/processes/processAddress";
import { doneElsewhere, foldedOnSandbox, type ProcessTile, processTilesOf, type RailSandbox, sandboxesMade, settledSetups } from "../../models/processes/processTiles";
import { useServingSlug } from "../../models/sandbox/environment/servingSlug";
import ProcessTiles from "../../parts/processes/ProcessTiles.vue";

// `sandboxRail`: drawn on a sandbox's own rail rather than Home's, so another sandbox's finished run is not its news.
const { tiled = new Set<string>(), sandboxRail = false } = defineProps<{ tiled?: ReadonlySet<string>; sandboxRail?: boolean }>();
const route = useRoute();
const router = useRouter();
const sandbox = useSandbox();
const { list, act } = useFaceProcesses();
const making = computed(() => newSandbox.value?.here.add.created.value?.id);
// Fixed for the rail's life (each shell mounts its own), so Home's rail never reads a sandbox's /environment.
const servingSlug = sandboxRail ? useServingSlug() : undefined;
const here = computed((): RailSandbox | undefined =>
    servingSlug === undefined ? undefined : { id: sandbox.activeSandboxId.value, slug: servingSlug.value },
);
const tiles = computed(() =>
    processTilesOf(
        list.value,
        (report) =>
            report.origin === `workspace` ||
            (report.sandboxId !== undefined && report.sandboxId === making.value) ||
            foldedOnSandbox(report, tiled) ||
            (here.value !== undefined && doneElsewhere(report, here.value)),
    ),
);
// A sandbox made on This computer (its own Add sandbox) is on the account's list from Create but drawn nowhere until it
// reports in, which this page hears only as its setup ends: the list is asked for again then, so its tile comes without a
// reload (2026-12-08).
watch(list, (now, before) => {
    if (sandboxesMade(before, now).length > 0) {
        void sandbox.refresh();
    }
});
// Each finished setup put away once: the app's list answers the press a moment later, and is not pressed again meanwhile.
const putAway = new Set<string>();
watch(
    () => settledSetups(list.value, tiled, sandbox.activeSandboxId.value),
    (done) => {
        // Gone from the list: a later setup of the same sandbox is put away in its turn.
        for (const id of putAway) {
            if (!done.some((report) => report.id === id)) {
                putAway.delete(id);
            }
        }
        for (const report of done) {
            if (putAway.has(report.id) || report.sandboxId === undefined) {
                continue;
            }
            putAway.add(report.id);
            if (report.sandboxId !== sandbox.activeSandboxId.value) {
                markReady(report.sandboxId);
            }
            act(report, `dismiss`);
        }
    },
    { immediate: true },
);
const selected = computed(() => processAskedBy(route));
// The new sandbox's tile, on a sandbox's rail only (Home's draws it among its sandboxes), from the press until its run ends.
const leads = computed(() => sandboxRail && readNewSandbox(newSandbox.value) !== undefined && newSandboxTileShown(route, newSandbox.value));
// Pushed, so Back returns to the chat or the screen the reader pressed it from.
const open = (tile: ProcessTile): void => {
    if (tile.report.sandboxId !== undefined && tile.report.sandboxId === making.value) {
        void router.push(ADD_SANDBOX_HOME_PATH);
        return;
    }
    if (selected.value !== tile.id) {
        void router.push(processOnHome(tile.id));
    }
};
</script>

<template>
    <ProcessTiles :tiles="tiles" :selected="selected" :lead="leads" @open="open">
        <NewSandboxTile v-if="leads" />
    </ProcessTiles>
</template>
