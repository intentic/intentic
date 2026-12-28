import { mkdir, open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { HISTORY_ROOT } from "@intentic/constants";
import type { RunnerNixOutcome } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { readHistorySpace } from "../../system/resources/storage/checkout-admission.js";
import { diskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import { type DiskVerdict, judgeWithLedger, MIN_JOB_BYTES, readDiskRoom } from "../../system/resources/storage/disk-room/disk-room.js";
import { spawnAs } from "../../workload/workload-class.js";
import { type NixDeclarationFile, nixDeclarationHash, readNixDeclaration, writeNixDeclaration } from "./nix-declaration.js";
import { nixDeclaresSomething, nixPackagesPath, nixProfileBytes, type NixProfileProvenance, nixProfileProvenance } from "./nix-profile.js";

/* A RUNNER'S NIX PROFILE CATCHES UP WITH ITS PARENT'S DECLARATION (2026-12-15). A sandbox builds its profile when an
   agent runs `environment nix add`, and again at boot when the store arrived without it (docker-entrypoint.sh,
   `environment nix boot`). A runner does neither on time: it boots before it has a declaration, and a package its parent
   adds later would reach its profile only when the container restarts. Meanwhile it reports a profile that does not
   match the parent's declaration and gets no work nobody placed (nix-runner-gap.ts). So whenever the parent sends its
   declaration (runners/runner-nix.ts) the runner compares its canonical content digest (excluding flake.lock and
   keep-in-image.json) with what its profile carries and, on any mismatch, starts `environment nix restore` in the
   background, which rebuilds it under the CLI's own lock and logs where the boot's rebuild does. A declaration that
   arrives during a build waits for its end, files and all, since the build reads and relocks them.

   Until 2026-12-24 this ran after a pull, which was taken to bring the declaration. None did, since the declaration is
   untracked, and a runner that lacks packages is given no turn to pull for: omen's stood idle from 12-15 on.

   One attempt per declaration a daemon sees: a build that fails, or a store this container cannot use, is not retried on
   every connect; a new declaration, or the next start's boot, tries again. One its disk has no room for is not an
   attempt: a profile runs to many gigabytes (17 on the sandbox this was written in), so it is judged as every other
   job that writes this disk is (storage/disk-room/), and asked again at the next send. */

// Where the boot's background rebuild logs (bin/environment-nix-store.mjs RESTORE_LOG), so a person finds both in one.
const restoreLog = (): string => process.env["INTENTIC_NIX_RESTORE_LOG"] ?? join(HISTORY_ROOT, "logs/environment-nix-restore.log");

interface NixCatchUpDeps {
    readonly workspaceRoot: string;
    // The profile's declared attributes and declaration provenance, undefined for no profile (nix-profile.ts nixProfileProvenance).
    readonly profile?: () => Promise<NixProfileProvenance | undefined>;
    // Runs the rebuild to its end; the real one is `environment nix restore` in the workspace, logged to the restore log.
    readonly restore?: (workspaceRoot: string) => Promise<void>;
    // What the profile here takes on disk already, undefined for none or unmeasured (nix-profile.ts nixProfileBytes).
    readonly profileBytes?: () => Promise<number | undefined>;
    // Whether this machine's disk takes `bytes` more, by the rule its checkouts are admitted by.
    readonly judge?: (bytes: number) => Promise<DiskVerdict>;
}

const runRestore = async (workspaceRoot: string): Promise<void> => {
    const log = restoreLog();
    await mkdir(dirname(log), { recursive: true });
    const handle = await open(log, "a");
    try {
        const child = spawnAs({ class: "install" }, "environment", ["nix", "restore"], {
            cwd: workspaceRoot,
            env: { ...process.env, WORKSPACE_ROOT: workspaceRoot },
            stdio: ["ignore", handle.fd, handle.fd],
        });
        await new Promise<void>((settle) => {
            child.once("error", () => settle());
            child.once("exit", () => settle());
        });
    } finally {
        await handle.close();
    }
};

/** Whether the built profile's provenance matches the wanted declaration digest. Pure. */
const matchesProfile = (wantedHash: string, profile: NixProfileProvenance | undefined): boolean =>
    profile !== undefined &&
    profile.declarationHash !== undefined &&
    (profile.declarationHash === wantedHash || profile.sourceHash === wantedHash);

// What a build may add to the disk: the parent's profile less what this one holds already, and never less than any job
// must find free, since a rebuild relocked to a newer image downloads packages both had.
const nixBuildBytes = (parentBytes: number | undefined, ownBytes: number | undefined): number =>
    Math.max(MIN_JOB_BYTES, (parentBytes ?? 0) - (ownBytes ?? 0));

/** What a parent sent: its declaration's files, and what its own profile takes on disk when it could measure it. */
export interface NixDeclarationSent {
    readonly files: readonly NixDeclarationFile[];
    readonly profileBytes?: number | undefined;
}

/**
 * What a runner does with the declaration its parent sent: keeps it, and starts the profile's rebuild when its
 * declaration differs from the profile's provenance and the disk has room, at most once per declaration digest and never
 * twice at once. The newest one that arrives during a build is taken when the build ends. Resolves once it decided, not
 * when the rebuild ends; throws only when the declaration could not be written.
 */
export const createNixCatchUp = (deps: NixCatchUpDeps): ((sent: NixDeclarationSent) => Promise<RunnerNixOutcome>) => {
    const profileHere = deps.profile ?? nixProfileProvenance;
    const bytesHere = deps.profileBytes ?? nixProfileBytes;
    const judge =
        deps.judge ?? (async (bytes: number) => judgeWithLedger(await readDiskRoom(() => readHistorySpace(deps.workspaceRoot, false)), bytes));
    let tried: string | undefined;
    let building = false;
    let waiting: NixDeclarationSent | undefined;
    // One decision at a time, so two sends at once never start two builds.
    let deciding: Promise<unknown> = Promise.resolve();

    const build = async (bytes: number, attemptedHash: string): Promise<void> => {
        const release = diskLedger.promise(bytes, "Nix profile");
        // the rebuild logs its own failure to the restore log; the runner's facts say the rest.
        await (deps.restore ?? runRestore)(deps.workspaceRoot).catch(() => undefined);
        release();
        // Clear `tried` only once the rebuilt profile matches so a rollback H1 -> H2 -> H1 rebuilds, while failures stay tried.
        const rebuilt = await profileHere().catch(() => undefined);
        if (matchesProfile(attemptedHash, rebuilt) && tried === attemptedHash) {
            tried = undefined;
        }
        building = false;
        const next = waiting;
        waiting = undefined;
        if (next !== undefined) {
            // a declaration that cannot be written now is sent again on the next connect.
            await catchUp(next).catch(() => undefined);
        }
    };

    const decide = async (sent: NixDeclarationSent): Promise<RunnerNixOutcome> => {
        if (building) {
            waiting = sent;
            return { state: "building" };
        }
        await writeNixDeclaration(deps.workspaceRoot, sent.files);
        const text = await readFile(nixPackagesPath(deps.workspaceRoot), "utf8");
        const declared = await readNixDeclaration(deps.workspaceRoot);
        if (declared === undefined) {
            return { state: "current" };
        }
        const wantedHash = nixDeclarationHash(declared);
        // a profile that cannot be read is taken as none, which the restore itself decides on again.
        const profile = await profileHere().catch(() => undefined);
        if (profile === undefined && !nixDeclaresSomething(text)) {
            return { state: "current" };
        }
        if (matchesProfile(wantedHash, profile)) {
            return { state: "current" };
        }
        if (wantedHash === tried) {
            return { state: "tried", detail: `its build did not match the declaration; ${restoreLog()} on the runner says why` };
        }
        // a profile that cannot be measured counts as nothing held, the larger figure.
        const bytes = nixBuildBytes(sent.profileBytes, await bytesHere().catch(() => undefined));
        const verdict = await judge(bytes).catch((error: Error): DiskVerdict => ({
            allowed: false,
            code: "no-room",
            reason: `its disk could not be read: ${errorMessage(error)}`,
            leftBytes: 0,
        }));
        if (!verdict.allowed) {
            return { state: "no-room", detail: verdict.reason };
        }
        tried = wantedHash;
        building = true;
        void build(bytes, wantedHash);
        return { state: "building" };
    };

    const catchUp = (sent: NixDeclarationSent): Promise<RunnerNixOutcome> => {
        const decided = deciding.then(() => decide(sent));
        // its caller hears of a failure; the next declaration is decided on all the same.
        deciding = decided.catch(() => undefined);
        return decided;
    };
    return catchUp;
};
