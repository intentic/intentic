import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { undefinedIfMissing } from "@intentic/base/errors";

/* WHETHER A SIGN-IN CAN BE READ ON ANOTHER MACHINE (2026-12-27). Chromium, and every Electron app, encrypts its cookies
 * (and what an app keeps with `safeStorage`) with a key from the desktop's keyring where one runs, and with a fixed one
 * where none does. No keyring runs in a sandbox: the values there begin with `v10`, the fixed key, and a copy of the
 * folder is signed in anywhere. One beginning with `v11` needs the keyring it was made with. Asked only where a keyring
 * was ever made, so a list costs nothing for it. */

const COOKIES = ["Cookies", "Network/Cookies", "Default/Cookies", "Default/Network/Cookies"];

const anyLocked = (file: string): boolean => {
    let db: DatabaseSync | undefined;
    try {
        db = new DatabaseSync(file, { readOnly: true });
        return db.prepare("SELECT 1 FROM cookies WHERE substr(encrypted_value, 1, 3) = CAST('v11' AS BLOB) LIMIT 1").get() !== undefined;
    } catch {
        // no such file, or one its app is writing: read as what a sandbox makes.
        return false;
    } finally {
        db?.close();
    }
};

/** Whether any cookie under these profile folders is locked with a keyring's key. */
export const keyringLocked = async (home: string, dirs: readonly string[]): Promise<boolean> => {
    const rings = (await readdir(join(home, ".local/share/keyrings")).catch(undefinedIfMissing)) ?? [];
    return rings.some((name) => name.endsWith(".keyring")) && dirs.some((dir) => COOKIES.some((file) => anyLocked(join(dir, file))));
};
