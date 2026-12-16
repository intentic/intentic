import { watch } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { nextRuntimeChange } from "../../client/sandbox/daemon/runtimePushes";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxScopeOf } from "../../client/sandbox/scope/useSandboxScope";
import { supportsRouteAt } from "../../client/sandbox/useDaemonRoutes";
import type { RecordAnswer, RecordDoors } from "./operationRecords";

// The ledger's records (operationRecords.ts) at the sandboxes themselves: the `undertakings` routes, each aimed at the
// sandbox its run is stamped with, and the daemon's `undertakings` push for when they moved.

// A report or a settle the sandbox answered, turned away (the claim no longer holds), or never heard.
const answered = async <T>(call: Promise<T>): Promise<RecordAnswer> => {
    try {
        await call;
        return `held`;
    } catch (error) {
        return error instanceof SandboxHttpError && (error.status === 404 || error.status === 409) ? `gone` : `unanswered`;
    }
};

// When a sandbox's records may have moved. The one on screen: its daemon's next `undertakings` push (a reconnect says
// every domain), or its leaving the screen. Another: its coming back on screen, where the read that follows catches up.
// No timer: a sandbox off screen is read again once it is on screen again.
const moved = (sandboxId: string, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
        // allow(sandbox-scope): only the sandbox on screen pushes to this window, so being on screen says how a move is heard
        const onScreen = activeSandboxId.value === sandboxId;
        const waiting = new AbortController();
        let finished = false;
        const finish = (): void => {
            if (finished) {
                return;
            }
            finished = true;
            waiting.abort();
            stop();
            signal.removeEventListener(`abort`, finish);
            resolve();
        };
        // allow(sandbox-scope): a sandbox leaving or coming back on screen is when its records are read again
        const stop = watch(activeSandboxId, (id) => {
            if ((id === sandboxId) !== onScreen) {
                finish();
            }
        });
        signal.addEventListener(`abort`, finish, { once: true });
        if (onScreen) {
            void nextRuntimeChange(`undertakings`, waiting.signal).then(finish);
        }
        if (signal.aborted) {
            finish();
        }
    });

/** The sandboxes' own record doors, for this window's ledger. */
export const sandboxRecordDoors: RecordDoors = {
    claim: (sandboxId, input) => sandboxScopeOf(sandboxId).rpc.undertakings.claim(input),
    report: (sandboxId, input) => answered(sandboxScopeOf(sandboxId).rpc.undertakings.report(input)),
    settle: (sandboxId, input) => answered(sandboxScopeOf(sandboxId).rpc.undertakings.settle(input)),
    list: (sandboxId) => sandboxScopeOf(sandboxId).rpc.undertakings.list({}),
    moved,
    kept: (sandboxId) => supportsRouteAt(sandboxId, `undertakings.claim`),
};
