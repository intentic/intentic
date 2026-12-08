import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomicSync } from "@intentic/base/fs";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";

/* The two secrets a connected computer's remoted runs with, one pair per device (2026-11-20): the uplink token it dials
   netd with, whose SHA-256 is all netd is told, and the media key it checks viewers' tokens with, castd's format. Kept
   in a file per device, owner-only, never logged, never sent anywhere but to the device.

   (2026-12-08) On the history volume (`remote-keys/` under historyRoot), beside the device enrollments, rather than the
   container's run directory: a container restart (idle sleep, a rebuild) empties /run and restarts netd with nothing
   registered, while remoted on the computer keeps dialling with the token it was started with. A pair that outlives the
   container lets the next daemon register that same token with the new netd (remote-access.ts `restore`), so the
   computer's uplink comes back by itself instead of being refused (401) until someone opens its screen. A pair an
   earlier build left in the run directory is moved here the first time the store is used. */

// Where builds before 2026-12-08 kept the pairs: emptied by every container restart, so only moved from.
export const RUN_DIR_REMOTE_KEYS = "/run/intentic/remote";

const KEY_BYTES = 32;

const NAME = /^[A-Za-z0-9_-]{1,64}$/u;

const KeysSchema = z.object({ uplinkToken: z.string().min(1), mediaKey: z.string().min(1) });

export interface RemoteKeys {
    // What remoted dials netd with, base64url.
    readonly uplinkToken: string;
    // What remoted checks tokens with, base64url; tokens are signed with its decoded bytes.
    readonly mediaKey: string;
}

// The lowercase hex SHA-256 of the uplink token, which is what netd is registered with.
export const digestOf = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

// The name a device's uplink goes by on netd's routes and socket: its connection key where that is already one
// (`[A-Za-z0-9_-]{1,64}`, every card id), else the key made safe with a digest of it after, so a WSL distro's connection
// (`rog::wsl:archlinux`) never meets a card that happens to be spelled like its safe form.
export const uplinkIdOf = (key: string): string => {
    if (NAME.test(key)) {
        return key;
    }
    const safe = key.replaceAll(/[^A-Za-z0-9_-]+/gu, "-").slice(0, 55);
    return `${safe}-${digestOf(key).slice(0, 8)}`;
};

export interface RemoteKeyStore {
    // The device's pair, made on first ask and read back after a restart.
    readonly of: (uplinkId: string) => RemoteKeys;
    // Whether a pair is held for it, without making one.
    readonly has: (uplinkId: string) => boolean;
    readonly forget: (uplinkId: string) => void;
    readonly held: () => readonly string[];
}

const fresh = (): RemoteKeys => ({ uplinkToken: randomBytes(KEY_BYTES).toString("base64url"), mediaKey: randomBytes(KEY_BYTES).toString("base64url") });

const SUFFIX = ".json";

const namesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(SUFFIX)) : []);

const readKeys = (path: string): RemoteKeys | undefined => (existsSync(path) ? parseJsonWith(readFileSync(path, "utf8"), KeysSchema) : undefined);

const writeKeys = (dir: string, uplinkId: string, keys: RemoteKeys): void => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(join(dir, `${uplinkId}${SUFFIX}`), JSON.stringify(keys), 0o600);
};

// Each pair `from` holds is written into `dir` unless `dir` already has one for that device, and removed from `from`.
// A file that is not a pair is left where it is.
const moveKeys = (from: string, dir: string): void => {
    for (const name of namesIn(from)) {
        const path = join(from, name);
        const keys = readKeys(path);
        if (keys === undefined) {
            continue;
        }
        const uplinkId = name.slice(0, -SUFFIX.length);
        if (readKeys(join(dir, name)) === undefined) {
            writeKeys(dir, uplinkId, keys);
        }
        rmSync(path, { force: true });
    }
};

// The pairs in `dir`, made owner-only (the directory 0700, each file 0600). `movedFrom`, where an earlier build kept
// them, is emptied into `dir` on the store's first use; only the daemon names it, so a test never touches the real one.
export const fileRemoteKeys = (dir: string, options: { readonly movedFrom?: string } = {}): RemoteKeyStore => {
    const pathOf = (uplinkId: string): string => join(dir, `${uplinkId}${SUFFIX}`);
    const cache = new Map<string, RemoteKeys>();
    let movedFrom = options.movedFrom;
    const ready = (): void => {
        if (movedFrom !== undefined) {
            const from = movedFrom;
            movedFrom = undefined;
            moveKeys(from, dir);
        }
    };
    const read = (uplinkId: string): RemoteKeys | undefined => {
        ready();
        return readKeys(pathOf(uplinkId));
    };
    return {
        of: (uplinkId) => {
            const known = cache.get(uplinkId) ?? read(uplinkId);
            if (known !== undefined) {
                cache.set(uplinkId, known);
                return known;
            }
            const made = fresh();
            writeKeys(dir, uplinkId, made);
            cache.set(uplinkId, made);
            return made;
        },
        has: (uplinkId) => cache.has(uplinkId) || read(uplinkId) !== undefined,
        forget: (uplinkId) => {
            ready();
            cache.delete(uplinkId);
            rmSync(pathOf(uplinkId), { force: true });
        },
        held: () => {
            ready();
            return namesIn(dir).map((name) => name.slice(0, -SUFFIX.length));
        },
    };
};
