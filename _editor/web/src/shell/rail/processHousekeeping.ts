import { computed, type Ref, watch } from "vue";
import { localFace } from "../../app/environments/local";
import type { ProcessAction, ProcessReport } from "../../app/environments/processes/processReport";
import type { SandboxSummary } from "@intentic/api-contract";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { markReady } from "../../features/home/newSandbox/newSandbox";
import { windowRole } from "../../lib/windows/windowRole";
import { useFaceProcesses } from "../../models/processes/faceProcesses";
import { sandboxesMade, settledSetups } from "../../models/processes/processTiles";
import { switchableSandboxes } from "../../models/sandbox/live/roster";

// WHAT A FINISHED PROCESS LEAVES TO DO, whether or not a rail draws it (2026-12-16). A sandbox made on This computer is on
// the account's list from Create but drawn nowhere until it reports in, which this window hears only as its setup ends:
// the list is asked for again then, so its tile comes without a reload (2026-12-08). A setup that finished for a sandbox
// the reader already has is put away, its sandbox's tile marked ready instead unless it is the one open. These ran from
// the rail's own watchers (RailProcesses.vue), so a window narrowed below the phone breakpoint, or a guest's, which draw
// no such rail, never asked for the list again and never put the setup away. Now a runner of the main window does it
// (shell/editorRunners.ts), signed in or not and with or without a sandbox open, and the rail only draws tiles.

/** What the housekeeping reads and does; the app's own unless a test hands in its stand-ins. */
export interface HousekeepingSeams {
    readonly list: Readonly<Ref<readonly ProcessReport[]>>;
    readonly act: (report: ProcessReport, act: ProcessAction) => void;
    readonly sandboxes: Readonly<Ref<readonly SandboxSummary[]>>;
    readonly activeSandboxId: Readonly<Ref<string | undefined>>;
    readonly refresh: () => Promise<void>;
    readonly markReady: (sandboxId: string) => void;
}

const liveSeams = (): HousekeepingSeams => {
    const sandbox = useSandbox();
    const { list, act } = useFaceProcesses();
    return {
        list,
        act,
        sandboxes: sandbox.sandboxes,
        activeSandboxId: sandbox.activeSandboxId,
        refresh: async () => {
            await sandbox.refresh();
        },
        markReady,
    };
};

// Each finished setup put away once: the app's list answers the press a moment later, and is not pressed again meanwhile.
// allow(module-state): the setups this window has put away, by run id, while the app's list still names them
const putAway = new Set<string>();

/** Test seam: the setups put away are module state, and one left by a test would be skipped by the next. */
export const forgetPutAway = (): void => {
    putAway.clear();
};

const putAwaySettled = (done: readonly ProcessReport[], seams: HousekeepingSeams): void => {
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
        if (report.sandboxId !== seams.activeSandboxId.value) {
            seams.markReady(report.sandboxId);
        }
        seams.act(report, `dismiss`);
    }
};

/**
 * Follows the processes the desktop app runs for this workspace and does what their ends leave to do. In the workspace's
 * main window alone: a popped-out panel's would press the same dismiss twice, and This computer's window keeps its own
 * (local/LocalShell.vue). For a runner of the `window` lifetime, whose scope it runs in.
 */
export const startProcessHousekeeping = (seams?: HousekeepingSeams): void => {
    if (seams === undefined && (windowRole !== `main` || localFace() !== undefined)) {
        return;
    }
    const at = seams ?? liveSeams();
    // The sandboxes the reader already has: the ones a rail draws a tile for, wherever it is drawn.
    const known = computed(() => new Set(switchableSandboxes(at.sandboxes.value).map((box) => box.id)));
    watch(at.list, (now, before) => {
        if (sandboxesMade(before, now).length > 0) {
            void at.refresh();
        }
    });
    const settled = computed(() => settledSetups(at.list.value, known.value, at.activeSandboxId.value));
    watch(
        () => settled.value.map((report) => `${report.id}:${report.sandboxId ?? ``}`).join(`\n`),
        () => putAwaySettled(settled.value, at),
        { immediate: true },
    );
};
