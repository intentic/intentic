import { randomUUID } from "node:crypto";
import { constants, copyFile, mkdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { AppFile } from "@intentic/sandbox-contract/schemas/native-apps";
import { isPcFile } from "@intentic/sandbox-contract/schemas/sends";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { statePath, stateRelPath } from "../../state-paths.js";
import { arrivalPath, arrivalsIn, isArrivalNow, safeFileName } from "../../workspace/downloads/landing.js";
import { resolveRealWithin } from "../../workspace/files/workspace-files-paths.js";

// WHERE AN INSTALLER IS (2026-12-31): a file of the workspace by its path, or one in the Downloads of the PC this sandbox
// came with by its id there, with where it was downloaded from as this sandbox wrote it down (workspace/downloads/landing.ts,
// filing/pc/). The sources install from the workspace, so one of the PC's is copied in for as long as its install takes.

export interface FoundInstaller {
    /** The file itself. */
    readonly file: string;
    /** What it is called where it is: its ending says its kind. */
    readonly name: string;
    readonly size: number;
    readonly from?: AppFile["from"];
    /** Its path in the workspace; absent for one on the PC. */
    readonly path?: string | undefined;
}

export const findInstaller = async (services: Pick<Services, "workspace" | "filing">, path: string): Promise<FoundInstaller | undefined> => {
    if (isPcFile(path)) {
        const lies = (await services.filing.pcFiles()).find(({ id }) => id === path);
        return lies && { file: lies.file, name: lies.name, size: lies.size, from: lies.from };
    }
    const { root } = services.workspace;
    const resolved = await resolveRealWithin(root, path);
    const info = resolved === undefined ? undefined : await stat(resolved.real).catch(undefinedIfMissing);
    if (resolved === undefined || info?.isFile() !== true) {
        return undefined;
    }
    const arrival = (await arrivalsIn(root)).find((held) => arrivalPath(held) === path && isArrivalNow(held, info.size));
    return { file: resolved.real, name: basename(path), size: info.size, path, ...opt("from", arrival?.from) };
};

const COPIES = ".intentic/records/artifacts/";
const COPIES_FOLDER = "installers";

export interface InWorkspace {
    readonly path: string;
    /** Its install is over: a copy made for it goes. */
    readonly done: () => Promise<void>;
}

/** The installer as a path of the workspace, copied in where it is outside. */
export const bringIntoWorkspace = async (root: string, { file, name, path }: FoundInstaller): Promise<InWorkspace> => {
    if (path !== undefined) {
        return { path, done: async () => undefined };
    }
    const at = [COPIES_FOLDER, randomUUID(), safeFileName(name)] as const;
    const to = statePath(root, COPIES, ...at);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(file, to, constants.COPYFILE_FICLONE);
    return { path: stateRelPath(COPIES, ...at), done: async () => await rm(join(to, ".."), { recursive: true, force: true }) };
};
