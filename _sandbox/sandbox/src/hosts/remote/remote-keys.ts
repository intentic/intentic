import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { queueOnFile, readTextIfExists, writeFileAtomic } from "@intentic/base/fs";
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
   earlier build left in the run directory is moved here as the store is loaded. */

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
    // Resolves once the pairs on disk are in memory. All below answers from memory at once, so a pair looked up and the
    // uplink registered or withdrawn with it are one step no other open comes between.
    readonly load: () => Promise<void>;
    // The device's pair, made on first ask and read back after a restart; a made one is on disk once `saved` resolves.
    readonly of: (uplinkId: string) => RemoteKeys;
    // Rejects with why the device's pair could not be written; it is then no longer held.
    readonly saved: (uplinkId: string) => Promise<void>;
    // Whether a pair is held for it, without making one.
    readonly has: (uplinkId: string) => boolean;
    readonly forget: (uplinkId: string) => void;
    readonly held: () => readonly string[];
}

const fresh = (): RemoteKeys => ({ uplinkToken: randomBytes(KEY_BYTES).toString("base64url"), mediaKey: randomBytes(KEY_BYTES).toString("base64url") });

const SUFFIX = ".json";

const namesIn = async (dir: string): Promise<string[]> => ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.endsWith(SUFFIX));

const readKeys = async (path: string): Promise<RemoteKeys | undefined> => {
    const text = await readTextIfExists(path);
    return text === undefined ? undefined : parseJsonWith(text, KeysSchema);
};

const writeKeys = async (dir: string, uplinkId: string, keys: RemoteKeys): Promise<void> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFileAtomic(join(dir, `${uplinkId}${SUFFIX}`), JSON.stringify(keys), 0o600);
};

// Each pair `from` holds is written into `dir` unless `dir` already has one for that device, and removed from `from`.
// A file that is not a pair is left where it is.
const moveKeys = async (from: string, dir: string): Promise<void> => {
    const names = await namesIn(from);
    if (names.length === 0) {
        return;
    }
    await Promise.all(
        names.map(async (name) => {
            const path = join(from, name);
            const [keys, existing] = await Promise.all([readKeys(path), readKeys(join(dir, name))]);
            if (keys === undefined) {
                return;
            }
            const uplinkId = name.slice(0, -SUFFIX.length);
            if (existing === undefined) {
                await writeKeys(dir, uplinkId, keys);
            }
            await rm(path, { force: true });
        }),
    );
};

// The pairs in `dir`, made owner-only (the directory 0700, each file 0600). `movedFrom`, where an earlier build kept
// them, is emptied into `dir` as they are loaded; only the daemon names it, so a test never touches the real one.
export const fileRemoteKeys = (dir: string, options: { readonly movedFrom?: string } = {}): RemoteKeyStore => {
    const pathOf = (uplinkId: string): string => join(dir, `${uplinkId}${SUFFIX}`);
    // Undefined for a device whose file holds no pair.
    const pairs = new Map<string, RemoteKeys | undefined>();
    const writes = new Map<string, Promise<void>>();
    let loading: Promise<void> | undefined;
    const readAll = async (): Promise<void> => {
        if (options.movedFrom !== undefined) {
            await moveKeys(options.movedFrom, dir);
        }
        const names = await namesIn(dir);
        const loaded = await Promise.all(names.map(async (name) => [name.slice(0, -SUFFIX.length), await readKeys(join(dir, name))] as const));
        for (const [uplinkId, keys] of loaded) {
            pairs.set(uplinkId, keys);
        }
    };
    // Behind any write or removal of the same file still going.
    const save = async (uplinkId: string, keys: RemoteKeys): Promise<void> => {
        try {
            await queueOnFile(pathOf(uplinkId), () => writeKeys(dir, uplinkId, keys));
        } catch (error) {
            if (pairs.get(uplinkId) === keys) {
                pairs.delete(uplinkId);
            }
            throw error;
        }
    };
    return {
        load: () => {
            loading ??= readAll().catch((error: unknown) => {
                loading = undefined;
                throw error;
            });
            return loading;
        },
        of: (uplinkId) => {
            const known = pairs.get(uplinkId);
            if (known !== undefined) {
                return known;
            }
            const made = fresh();
            pairs.set(uplinkId, made);
            const write = save(uplinkId, made);
            // `saved` is who hears it failed.
            write.catch(() => undefined);
            writes.set(uplinkId, write);
            return made;
        },
        saved: (uplinkId) => writes.get(uplinkId) ?? Promise.resolve(),
        has: (uplinkId) => pairs.get(uplinkId) !== undefined,
        forget: (uplinkId) => {
            pairs.delete(uplinkId);
            writes.delete(uplinkId);
            // a file that stays names a pair no computer runs with; the next one made for the device replaces it.
            void queueOnFile(pathOf(uplinkId), () => rm(pathOf(uplinkId), { force: true })).catch(() => undefined);
        },
        held: () => [...pairs.keys()],
    };
};
