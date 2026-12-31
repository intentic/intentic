import { errorMessage } from "@intentic/base/errors";
import { STATE_DIR } from "@intentic/constants";
import { downloadsContract } from "@intentic/sandbox-contract/contracts/downloads.contract";
import type { Filing } from "@intentic/sandbox-contract/schemas/filing";
import { isPcFile } from "@intentic/sandbox-contract/schemas/sends";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { callerEditFence, callerFence } from "../auth/caller-fence.js";
import { savePlacement } from "../compliance/save-placement.js";
import type { SettingsSaver } from "../compliance/save-settings.js";
import type { Services } from "../composition.js";
import { refusedWith } from "../http/refusal.js";
import { DOWNLOADS_FOLDER, folderOfPath, restoreArrival } from "../workspace/downloads/landing.js";
import { resolveWorkspacePath } from "../workspace/files/workspace-files-paths.js";
import { fenceOpens } from "../workspace/layout/workspace-fence.js";
import { withFilingPlaced } from "./filing-jobs.js";

// `downloads.*` past the list itself (sends/downloads.routes.ts): where files that arrive go. Each caller is told of the
// folders they may see, and moves files between those they may change.

export type FilingRoutesDeps = Pick<Services, "filing" | "history"> & SettingsSaver;

// Where nothing off the web goes, though a person may edit there by hand: the sandbox's own state, and a repository's insides.
const CLOSED: ReadonlySet<string> = new Set([STATE_DIR, ".git"]);

// What the model that writes said instead of an answer, in its own words.
const answered = <T>(asked: Promise<T>): Promise<T> =>
    asked.catch((error: unknown) => {
        throw refusedWith(503, errorMessage(error));
    });

export const createFilingRoutes = (services: FilingRoutesDeps) => {
    const { filing, workspace, history } = services;
    const i = implement(downloadsContract).$context<OrpcContext>();

    const mayWrite = (context: OrpcContext, path: string): void => {
        if (!fenceOpens(callerEditFence(context.actor.reach), path)) {
            throw refusedWith(403, "That folder is outside your access to this sandbox.");
        }
    };
    // A folder as somebody names it: inside the workspace however it is linked, spelled as it is on disk, and open to them.
    const folderFor = async (context: OrpcContext, folder: string): Promise<string> => {
        const named = folder.replace(/\/+$/u, "");
        const resolved = await resolveWorkspacePath(workspace.root, named);
        if (resolved.kind !== "inside" || resolved.realRel !== named || named.split("/").some((segment) => CLOSED.has(segment))) {
            throw refusedWith(400, "Pick a folder of this workspace.");
        }
        mayWrite(context, named);
        return named;
    };
    const seenBy = async (context: OrpcContext): Promise<Filing> => {
        const fence = callerFence(context.actor.reach);
        const state = await filing.state();
        const sees = (folder: string): boolean => fenceOpens(fence, folder);
        const changes = sees(DOWNLOADS_FOLDER) ? state.trial?.changes?.filter(({ folder }) => sees(folder)) : undefined;
        return {
            ...state,
            folders: state.folders.filter(({ path }) => sees(path)),
            rules: state.rules.filter(({ folder }) => sees(folder)),
            ...(state.trial === undefined
                ? {}
                : { trial: { ...state.trial, changes, filed: state.trial.filed.filter(({ folder }) => sees(folder)) } }),
        };
    };
    const told = async (context: OrpcContext, change: Promise<unknown>): Promise<Filing> => {
        await change;
        return seenBy(context);
    };

    return {
        filing: i.filing.handler(({ context }) => seenBy(context)),
        setFiling: i.setFiling.handler(async ({ input, context }) => {
            if (input.on === true) {
                await savePlacement(services, withFilingPlaced);
            }
            return told(context, filing.set(input));
        }),
        setFolder: i.setFolder.handler(async ({ input, context }) => {
            if (!(await filing.setFolder({ ...input, path: await folderFor(context, input.path) }))) {
                throw refusedWith(404, "There is no such folder.");
            }
            return seenBy(context);
        }),
        forgetRule: i.forgetRule.handler(({ input, context }) => told(context, filing.forgetRule(input.id))),
        file: i.file.handler(async ({ input, context }) => {
            mayWrite(context, isPcFile(input.path) ? DOWNLOADS_FOLDER : input.path);
            const moved = await filing.file(input.path, await folderFor(context, input.folder));
            if (moved === undefined) {
                throw refusedWith(404, "That file or folder is not there any more.");
            }
            history.notifyUserWrite();
            return moved;
        }),
        restore: i.restore.handler(async ({ input, context }) => {
            mayWrite(context, DOWNLOADS_FOLDER);
            mayWrite(context, input.path);
            const folder = folderOfPath(input.path);
            if (folder === "") {
                mayWrite(context, folder);
            } else {
                await folderFor(context, folder);
            }
            const resolved = await resolveWorkspacePath(workspace.root, input.path);
            if (resolved.kind !== "inside" || resolved.realRel !== input.path) {
                throw refusedWith(400, "Pick a downloaded file in this workspace.");
            }
            const path = await restoreArrival(workspace.root, input.path);
            if (path === undefined) {
                throw refusedWith(409, "The file has changed or the original is no longer available.");
            }
            history.notifyUserWrite();
            return { path };
        }),
        tryFiling: i.tryFiling.handler(async ({ context }) => {
            await savePlacement(services, withFilingPlaced);
            return told(context, filing.tryOut());
        }),
        fileSuggested: i.fileSuggested.handler(async ({ context }) => {
            mayWrite(context, DOWNLOADS_FOLDER);
            const fence = callerEditFence(context.actor.reach);
            const moved = await filing.fileSuggested((folder) => fenceOpens(fence, folder));
            history.notifyUserWrite();
            return { moved };
        }),
        writeLines: i.writeLines.handler(({ context }) => told(context, answered(filing.writeLines()))),
        suggestFolders: i.suggestFolders.handler(async () => ({ folders: [...(await answered(filing.suggestFolders()))] })),
        makeFolder: i.makeFolder.handler(async ({ input, context }) => {
            mayWrite(context, DOWNLOADS_FOLDER);
            if (input.files.some((path) => !isPcFile(path) && folderOfPath(path) !== DOWNLOADS_FOLDER)) {
                throw refusedWith(400, "Only files in Downloads go into a new folder.");
            }
            const moved = await filing.makeFolder({ ...input, folder: await folderFor(context, input.folder) });
            if (moved === undefined) {
                throw refusedWith(409, "Something of that name is there already, and it is no folder.");
            }
            history.notifyUserWrite();
            return { moved };
        }),
    };
};
