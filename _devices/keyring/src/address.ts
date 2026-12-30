import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { agentHome } from "@intentic/local-agent";
import { INTENTIC_OS_RELEASE_PATH } from "@intentic/sandbox-contract/schemas/intentic-os";

// Where the keyring keeps its files and answers: `~/.intentic/keyring` (0700), and its pipe. On Windows a named pipe
// carrying a hash of the user's name, so two people on one computer never reach each other's keyring by accident; a
// unix socket inside the keyring's own directory elsewhere, whose 0700 parent is what keeps other users out.

export const KEYRING_HOME = "keyring";

// Intentic OS keeps the passwords itself (service/os/, `_hosts/os/base/passwords.blood`): in an account of its own, with a
// program from its own image, behind a socket of its own. Nothing is installed, started or updated for it from here.
const SYSTEM_DOOR = "/run/os/passwords.sock";
export const SYSTEM_KEYRING = "/usr/bin/intentic-keyring";

/** Whether this computer's system keeps the passwords itself. An Intentic OS from before it could has no such program. */
export const keptBySystem = (has: (path: string) => boolean = existsSync, platform: NodeJS.Platform = process.platform): boolean =>
    platform === "linux" && has(INTENTIC_OS_RELEASE_PATH) && has(SYSTEM_KEYRING);

export interface KeyringPaths {
    readonly dir: string;
    // The vault: entries sealed under the vault key, and the key wrapped for each way of unlocking (vault.ts).
    readonly vault: string;
    // The keys the keyring needs while locked: its `seal` key pair, and the sandboxes' pinned keys (keys.ts).
    readonly keys: string;
    // What happened, one JSON line per decision, never a value (audit.ts).
    readonly audit: string;
    readonly log: string;
    readonly pid: string;
    // The pipe or socket.
    readonly address: string;
}

// A short hash of this user's name: in the pipe's name, and in the Windows Hello credential's.
const userTag = (): string => createHash("sha256").update(userInfo().username.toLowerCase()).digest("hex").slice(0, 12);

export const keyringAddress = (dir: string, platform: NodeJS.Platform = process.platform): string =>
    platform === "win32" ? `\\\\.\\pipe\\intentic-keyring-${userTag()}` : join(dir, "keyring.sock");

/** The person's own keyring, or the one in `dir`. */
export const keyringPaths = (dir?: string, platform: NodeJS.Platform = process.platform): KeyringPaths => {
    const paths = pathsIn(dir ?? agentHome(KEYRING_HOME).dir, platform);
    return dir === undefined && keptBySystem() ? { ...paths, address: SYSTEM_DOOR } : paths;
};

const pathsIn = (dir: string, platform: NodeJS.Platform): KeyringPaths => ({
    dir,
    vault: join(dir, "vault.json"),
    keys: join(dir, "keys.json"),
    audit: join(dir, "audit.jsonl"),
    log: join(dir, "keyring.log"),
    pid: join(dir, "keyring.pid"),
    address: keyringAddress(dir, platform),
});
