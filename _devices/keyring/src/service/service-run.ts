import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { serialLock, sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { rotateIfLarge } from "@intentic/local-agent";
import { type KeyringPaths, keyringPaths } from "../address.js";
import { fileAudit } from "../audit.js";
import { BackendReader } from "../backends.js";
import type { Consent } from "../consent/consent.js";
import type { Dpapi } from "../dpapi.js";
import { fileStanding, STANDING_FILE, type StandingSeal } from "./standing.js";
import { Keyring } from "../core.js";
import { fetchSandboxKeys } from "../keyring-fetch.js";
import { loadKeys, saveKeys } from "../keys.js";
import type { Runner } from "../run.js";
import type { KeyringHandler } from "../server.js";
import { readVaultFile, unwrapPassphrase, type VaultFile, writeVaultFile } from "../vault.js";
import { KEYRING_VERSION } from "../version.js";
import { type DoorPlace, type ProofVerdict, serveDoor } from "./channel.js";
import type { Challenge, DoorFile, Proof } from "./door.js";
import { HelperLink, remoteTypist } from "./remote.js";

// `intentic-keyring service run --user <id>`: the protected keyring, run by the system as an account of its own (LOCAL
// SERVICE from a startup task on Windows, the `intentic-keyring` user from a systemd unit on Linux). The same core as
// the per-user keyring had, over the vault in a folder only that account reads, with the session helper for its prompts
// and typing. What differs by platform comes in a ServiceRun (service-run-windows.ts, service-run-linux.ts).

export interface ServiceRun {
    // The folder holding vault.json, keys.json and audit.jsonl.
    readonly vaultDir: string;
    readonly place: DoorPlace;
    readonly consent: (link: HelperLink, files: KeyringPaths) => Consent;
    readonly helloCredential: (files: KeyringPaths) => Promise<string>;
    // The challenge for a helper once the vault is set up.
    readonly challenge: (files: KeyringPaths) => Promise<Challenge>;
    // Whether a Hello or polkit proof answers `challenge` (the recovery key and `unset` are checked here), or that it
    // could ask nobody.
    readonly proven: (challenge: Challenge, proof: Proof, files: KeyringPaths) => Promise<ProofVerdict>;
    // What a vault the core writes goes through first (the Linux service's own wrap); as written where absent.
    readonly beforeWrite?: (file: VaultFile) => Promise<VaultFile>;
    // A setup that went through, with the vault key its recovery key opens: the Linux service wraps it under its own, and
    // lets go of a helper that was let in before setup with nothing to prove.
    readonly afterSetup?: (vaultKey: Buffer, link: HelperLink) => Promise<void>;
    // DPAPI for the service's account, which the Windows Hello wrap keeps its secret under (dpapi.ts): Windows only.
    readonly dpapi?: Dpapi;
    // How an unlock kept across restarts is sealed for the service's account (standing.ts); absent, restarts lock.
    readonly standingSeal?: StandingSeal;
    // The door file written where the user can read it, and nobody else.
    readonly publish: (door: DoorFile, log: (message: string) => void) => Promise<void>;
}

const recoveryOpens = async (files: KeyringPaths, passphrase: string): Promise<boolean> => {
    const file = await readVaultFile(files.vault);
    const key = file === undefined ? undefined : await unwrapPassphrase(file.wraps, passphrase);
    key?.fill(0);
    return key !== undefined;
};

/** Whether `proof` answers `challenge`: the parts every platform shares, then the platform's own. */
export const provenBy = async (run: Pick<ServiceRun, "proven">, files: KeyringPaths, challenge: Challenge, proof: Proof): Promise<ProofVerdict> => {
    switch (proof.method) {
        case "declined":
            return false;
        // Before setup there is nothing to protect, and nothing yet to prove with: the helper is let in to enrol Hello.
        // Asked again here, so a vault set up meanwhile is not opened to a helper that proved nothing.
        case "unset":
            return challenge.method === "unset" && (await readVaultFile(files.vault)) === undefined;
        case "passphrase":
            return await recoveryOpens(files, proof.passphrase);
        default:
            return await run.proven(challenge, proof, files);
    }
};

// How long a setup waits for the session helper. The service and the helper start together, and when the helper looked
// for the door every 5 s (it watches for it now), a setup sent the moment the service answered found no helper: Hello
// was skipped as "not here" (a vault the recovery key alone opens, asked for at every sign-in and every yes), and the
// helper, arriving a moment later, asked for a recovery key the person had not been shown yet.
const SETUP_WAITS_FOR_HELPER_MS = 12_000;

// The core's handler, with a setup held until the session helper is there to enrol Hello and answer for this session,
// and a setup that went through handed to the platform: the Linux service wraps the vault key under its own key then,
// while the recovery key it was made with is still in hand.
const withAfterSetup = (keyring: Keyring, run: ServiceRun, files: KeyringPaths, link: HelperLink, log: (message: string) => void): KeyringHandler => ({
    handle: async (request) => {
        if (request.op === "setup" && (await readVaultFile(files.vault)) === undefined && !(await link.whenReady(SETUP_WAITS_FOR_HELPER_MS))) {
            log("setting up with no session helper connected: Hello cannot be enrolled");
        }
        const answer = await keyring.handle(request);
        if (request.op === "setup" && answer.ok && run.afterSetup !== undefined) {
            const file = await readVaultFile(files.vault);
            const key = file === undefined ? undefined : await unwrapPassphrase(file.wraps, request.passphrase);
            if (key !== undefined) {
                await run.afterSetup(key, link);
                key.fill(0);
                if (file !== undefined && run.beforeWrite !== undefined) {
                    await writeVaultFile(files.vault, files.dir, await run.beforeWrite(file));
                }
            }
        }
        return answer;
    },
});

/** The service's own log: a line per message, in order, rolled as the audit is (audit.ts), so a service that never stops never grows it past two files. */
export const serviceLog = (path: string, limit?: number): ((message: string) => void) => {
    const queue = serialLock();
    return (message) => {
        const line = `${new Date().toISOString()} service: ${message}\n`;
        const written = queue(async () => {
            await rotateIfLarge(path, limit);
            await appendFile(path, line);
        });
        // allow(silent-catch): the log is where a failure would be said, so a line it cannot take has nowhere else to go.
        void written.catch(() => undefined);
    };
};

export const runService = async (run: ServiceRun, runner: Runner): Promise<never> => {
    const files = keyringPaths(run.vaultDir, "linux");
    const log = serviceLog(files.log);
    const link = new HelperLink();
    const beforeWrite = run.beforeWrite ?? ((file: VaultFile) => Promise.resolve(file));
    const keyring = new Keyring({
        vault: { read: async () => await readVaultFile(files.vault), write: async (file) => await writeVaultFile(files.vault, files.dir, await beforeWrite(file)) },
        keys: { read: async () => await loadKeys(files.keys, files.dir), write: async (keys) => await saveKeys(files.keys, files.dir, keys) },
        consent: run.consent(link, files),
        typist: remoteTypist(link),
        backends: new BackendReader(runner),
        fetchKeys: async (sandbox) => await fetchSandboxKeys(sandbox),
        audit: fileAudit(files.audit, files.dir),
        now: Date.now,
        sleep: async (ms) => await sleep(ms),
        version: KEYRING_VERSION,
        helloCredential: await run.helloCredential(files),
        dpapi: run.dpapi,
        log,
        standing: run.standingSeal === undefined ? undefined : fileStanding(join(files.dir, STANDING_FILE), files.dir, run.standingSeal, log),
    });
    const token = randomBytes(32).toString("base64url");
    const { port } = await serveDoor(
        {
            handler: withAfterSetup(keyring, run, files, link, log),
            link,
            token,
            challenge: async () => ((await readVaultFile(files.vault)) === undefined ? { method: "unset" } : await run.challenge(files)),
            proven: async (challenge, proof) => await provenBy(run, files, challenge, proof),
            log,
        },
        run.place,
    );
    const door: DoorFile = run.place.kind === "unix" ? { socket: run.place.path, token, pid: process.pid } : { port: port ?? 0, token, pid: process.pid };
    try {
        await run.publish(door, log);
    } catch (error) {
        // A service nobody can find is worse than one that is down: Task Scheduler and systemd both restart one that
        // exits, and the log says why, where a process left listening behind no door would sit there unreachable.
        log(`could not publish the door file, so nothing could reach this keyring: ${errorMessage(error)}`);
        process.exit(1);
    }
    log(`keyring ${KEYRING_VERSION} listening on ${run.place.kind === "unix" ? run.place.path : `127.0.0.1:${String(port)}`}`);
    return await new Promise<never>(() => undefined);
};
