import { sandboxShallowRef } from "@intentic/extension-api";
import type { WorkspaceFile } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { scopeFields, scopeKey, type ViewScope, workspaceScope } from "../../../app/workspaceScope";
import { changeEpochOf } from "../changes/useWorkspaceLive";

// The only way the browser reads workspace text: a bounded window, never the whole file. The daemon clamps `limit` to
// its own MAX_TEXT_BYTES and reports the range it served, so this is a request, not a guarantee. Larger than
// TEXT_EDIT_MAX_BYTES, so anything editable arrives in one window.
export const FILE_WINDOW_BYTES = 4 * 1024 * 1024;

// Negative `offset` counts from the file's end (what a tail wants, without a stale stat). A missing path resolves
// `present: false`; only a refused or unreachable read throws. `scope` reads another tree than the one on screen (a
// reference that names its own, a surface that reads its own copy); `SHARED_SCOPE` is the shared one, and absent
// is the Workspace's.
export const readFileWindow = (path: string, opts?: WindowOptions): Promise<WorkspaceFile> => {
    const scope = opts?.scope ?? workspaceScope();
    const early = opts?.offset === undefined && opts?.limit === undefined ? takeWarmed(path, scope, opts?.signal) : undefined;
    // A read made ahead that failed says nothing about the one asked for now.
    return early === undefined
        ? read(path, scope, opts)
        : early.catch((err) => (opts?.signal?.aborted === true ? Promise.reject(err) : read(path, scope, opts)));
};

interface WindowOptions {
    readonly offset?: number;
    readonly limit?: number;
    readonly signal?: AbortSignal;
    readonly scope?: ViewScope;
}

const read = (path: string, scope: ViewScope, opts?: WindowOptions): Promise<WorkspaceFile> =>
    sandboxRpc.workspace.file(
        { path, limit: opts?.limit ?? FILE_WINDOW_BYTES, offset: opts?.offset, ...scopeFields(scope) },
        { signal: opts?.signal },
    );

// THE READ A PRESS IS ABOUT TO ASK FOR, started while the pointer rests on the row it will press: the trip to the sandbox
// is most of the wait for a file, and a read that takes longer than a glance puts a placeholder up for half a second.
// One at a time, for the next open alone, and never past a change to the file.
const WARM_FOR_MS = 5_000;

interface Warmed {
    readonly key: string;
    readonly epoch: number;
    readonly at: number;
    readonly stop: AbortController;
    readonly window: Promise<WorkspaceFile>;
}
const warmed = sandboxShallowRef<Warmed | undefined>(() => undefined);

const warmKey = (path: string, scope: ViewScope): string => `${scopeKey(scope)}\n${path}`;
const stillWarm = (held: Warmed, path: string, scope: ViewScope): boolean =>
    held.key === warmKey(path, scope) && held.epoch === changeEpochOf(path, scope) && Date.now() - held.at < WARM_FOR_MS;

const takeWarmed = (path: string, scope: ViewScope, signal: AbortSignal | undefined): Promise<WorkspaceFile> | undefined => {
    const held = warmed.value;
    if (held === undefined || signal?.aborted === true || !stillWarm(held, path, scope)) {
        return undefined;
    }
    warmed.value = undefined;
    signal?.addEventListener(`abort`, () => held.stop.abort(), { once: true });
    return held.window;
};

/** Reads `path` ahead of the open that is probably coming, in place of the last file read ahead. */
export const warmFileWindow = (path: string, scope: ViewScope = workspaceScope()): void => {
    const held = warmed.value;
    if (held !== undefined && stillWarm(held, path, scope)) {
        return;
    }
    held?.stop.abort();
    const stop = new AbortController();
    const window = read(path, scope, { signal: stop.signal });
    // Nobody may ever ask for it, so its failure is nobody's: the open that takes it reads again.
    window.catch(() => {});
    warmed.value = { key: warmKey(path, scope), epoch: changeEpochOf(path, scope), at: Date.now(), stop, window };
};
