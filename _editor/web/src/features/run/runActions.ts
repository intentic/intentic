import { t } from "@intentic/ui/i18n";
import { computed, type InjectionKey, onScopeDispose, ref, type Ref } from "vue";
import type { Router } from "vue-router";
import type { AgentFix } from "../../models/fixes/agentFix";
import type { PreviewTarget } from "../../models/preview/previewModel";
import { PREVIEW_PRESSES, PREVIEW_PROCESS, processPress } from "../../models/preview/previewPresses";
import { startRefusedFix } from "../../models/runs/runFixes";
import { screenRoute } from "../../models/sandbox/devices/deviceLinks";
import { openScreenBeside } from "../../models/sandbox/devices/remote/screenPlaces";
import { useRunLog, useRunPresses } from "../../models/runs/useRunTargets";
import { openPreviewBeside } from "../../workbench/browsers/browsersSurface";
import { operationAt, runOperation, useOperations } from "../../workbench/operations/operations";
import type { RunItem, RunLane } from "./runLanes";
import type { RunRow } from "./runRows";
import { SANDBOX } from "./runRows";

/* WHAT THE RUN VIEW'S ROWS PRESS, made once by the view and handed to every row: the computers' presses kept in the
   operations ledger (useRunPresses), the sandbox's Run and Stop and their refusal, the one row open at a time and the
   log it follows. One owner, so a refusal is said once at the top of the view however many rows could have caused it,
   and opening a row closes the one open on another lane. A sandbox row's presses are its live app's, under the key
   Browsers' tab of that app reads (models/preview/previewPresses.ts): a Run pressed here holds that tab's Start too. */

interface Live {
    readonly start: (target: PreviewTarget) => Promise<void>;
    readonly stop: (target: PreviewTarget) => Promise<void>;
}

// The row open now: its lane's place and its key there.
interface OpenRow {
    readonly place: string;
    readonly key: string;
}

const pressOf = (row: RunRow) => (row.sandboxId === undefined ? undefined : operationAt(PREVIEW_PROCESS(row.sandboxId)));

// The newest refused press on a sandbox row on the lanes, with what an agent would be asked about a refused start.
const newestRefusal = (lanes: readonly RunLane[]): { readonly text: string; readonly fix: AgentFix | undefined } | undefined => {
    const refused = lanes
        .flatMap((lane) => (lane.place === SANDBOX ? [...lane.active, ...lane.idle] : []))
        .flatMap((item) => {
            const run = item.row === undefined ? undefined : pressOf(item.row);
            return run?.state === `failed` && run.failure !== undefined && item.row !== undefined
                ? [{ item, row: item.row, run, failure: run.failure }]
                : [];
        })
        .toSorted((a, b) => a.run.order - b.run.order)
        .at(-1);
    if (refused === undefined) {
        return undefined;
    }
    const { item, row, run, failure } = refused;
    const reason = failure.detail ?? failure.title;
    if (run.tag !== `starting`) {
        return { text: failure.detail === undefined ? failure.title : `${failure.title} ${failure.detail}`, fix: undefined };
    }
    return {
        text: t(`run.view.couldntStart`, { target: row.name, reason }),
        fix:
            item.repo === undefined
                ? undefined
                : startRefusedFix({ repo: item.repo, target: row.name, reason, title: t(`run.view.couldntStart`, { target: row.name, reason: `` }) }),
    };
};

export function useRunActions(router: Router, live: Live, lanes: Ref<readonly RunLane[]>, visible: Ref<boolean>) {
    const presses = useRunPresses();

    // Every press on a live app is watched while the view is up, so one that ends here is said here rather than as a
    // receipt. The view itself holds none of them: leaving it mid-start leaves the start with the ledger, whose receipt
    // opens the app beside wherever the reader is by then.
    useOperations(PREVIEW_PRESSES);
    let shown = true;
    onScopeDispose(() => {
        shown = false;
    });
    // Whether a Run or Stop on the row's app is going, pressed here or in Browsers.
    const pressing = (row: RunRow): boolean => pressOf(row)?.state === `running`;
    const sandboxFailure = computed(() => newestRefusal(lanes.value));

    const show = (row: RunRow): void => {
        if (row.sandboxId !== undefined) {
            openPreviewBeside(router, row.sandboxId);
        }
    };

    // A program on a computer shows on that computer's screen (a window it opens, a VM's display), so seeing it is
    // that screen, live, beside the section as Browsers shows a sandbox app; a window with no side panel opens its full
    // page in Devices. A run lane's place is the device card's id, which is both its machine's key and its native side's
    // connection, the side whose screen it is.
    const showScreen = (device: string): void => {
        if (!openScreenBeside({ machine: device, device, name: device })) {
            void router.push(screenRoute(device, device));
        }
    };

    // Run in the sandbox: started under the app's own key, so Browsers' tab of it holds its Start meanwhile. Seen through
    // here, the app opens beside once it is up; ended with nobody watching, its receipt is how to open it.
    const runInSandbox = async (item: RunItem): Promise<void> => {
        const row = item.row;
        const target = row?.sandbox;
        if (target === undefined || row === undefined) {
            return;
        }
        const started = await runOperation(PREVIEW_PROCESS(target.id), processPress(target, `starting`, live.start), { back: () => show(row) });
        if (shown && started.kind === `ran` && started.run.state === `done`) {
            show(row);
        }
    };

    const stopInSandbox = (row: RunRow): void => {
        if (row.sandbox !== undefined) {
            void runOperation(PREVIEW_PROCESS(row.sandbox.id), processPress(row.sandbox, `stopping`, live.stop));
        }
    };

    const open = ref<OpenRow | undefined>(undefined);
    const isOpen = (place: string, item: RunItem): boolean => open.value?.place === place && open.value.key === item.key;
    const setOpen = (place: string, item: RunItem, opened: boolean): void => {
        open.value = opened ? { place, key: item.key } : undefined;
    };

    // The open row's newest run on its computer, read off the lanes as they are now (a Restart makes a new run), and
    // followed while the row is open.
    const logDevice = computed(() => (open.value === undefined || open.value.place === SANDBOX ? undefined : open.value.place));
    const logRun = computed(() => {
        const opened = open.value;
        const lane = opened === undefined ? undefined : lanes.value.find((candidate) => candidate.place === opened.place);
        return [...(lane?.active ?? []), ...(lane?.idle ?? [])].find((item) => item.key === opened?.key)?.run?.id;
    });
    const log = useRunLog(
        logDevice,
        logRun,
        computed(() => visible.value && logRun.value !== undefined),
    );

    return { ...presses, pressing, sandboxFailure, show, showScreen, runInSandbox, stopInSandbox, isOpen, setOpen, logRun, log };
}

export type RunActions = ReturnType<typeof useRunActions>;

export const RUN_ACTIONS: InjectionKey<RunActions> = Symbol(`runActions`);
