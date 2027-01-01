import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { MachineIdSchema } from "@intentic/sandbox-contract/schemas/hosts";
import { baseDir } from "./config.js";

// WHICH COMPUTER THIS IS, minted once and kept: the id a sandbox joins this machine's enrollments, sync enrollment and
// device rows on (the contract's MachineIdSchema says why never a hostname). Created at install (completeSetup) and by
// whichever command first needs it on a machine installed before it existed. A WSL distro's agent is started by its
// Windows side, which hands it the PC's own id: a distro is an environment of that computer, not a second computer.

const machineIdPath = join(baseDir, "machine-id");

// How the Windows side hands its id to the agents it starts in each distro (carried across by WSLENV).
export const MACHINE_ID_ENV = "INTENTIC_MACHINE_ID";

const valid = (value: string | undefined): string | undefined => MachineIdSchema.safeParse(value?.trim()).data;

// No file yet is no id; an unreadable one throws rather than being minted over.
const read = (path: string): string | undefined => {
    try {
        return valid(readFileSync(path, "utf8"));
    } catch (error) {
        return undefinedIfMissing(error);
    }
};

// Temp-then-rename, so a reader never sees half an id.
const write = (path: string, id: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileAtomicSync(path, `${id}\n`, 0o644);
};

// Cached for this process's own machine-id path once settled, so report/hostFacts calls do not synchronously read and
// Zod-parse the file every 15 seconds. Keyed on the handed-down env value so a test or env update still wins.
let cachedId: { readonly handed: string | undefined; readonly value: string } | undefined;

// This machine's id. Synchronous on purpose: the Windows side spawns its distros' agents from a synchronous seam, and
// a file this small is cheaper than the promise around it. A handed-down id wins over a stored one and replaces it, so a
// distro that ran standalone before its Windows side supervised it joins the PC from then on.
export const machineId = (env: NodeJS.ProcessEnv = process.env, path: string = machineIdPath): string => {
    const handed = valid(env[MACHINE_ID_ENV]);
    if (path === machineIdPath && env === process.env && cachedId !== undefined && cachedId.handed === handed) {
        return cachedId.value;
    }
    const stored = read(path);
    let resolved: string;
    if (handed !== undefined) {
        if (handed !== stored) {
            write(path, handed);
        }
        resolved = handed;
    } else if (stored !== undefined) {
        resolved = stored;
    } else {
        const minted = `m-${randomUUID()}`;
        write(path, minted);
        resolved = minted;
    }
    if (path === machineIdPath && env === process.env) {
        cachedId = { handed, value: resolved };
    }
    return resolved;
};
