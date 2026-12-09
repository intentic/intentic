import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";

/* THE VARIABLES THE NIX PROFILE ASKS FOR (2026-12). A package that a program finds only through a variable writes it as a
   `NAME=value` line into the profile's share/intentic-environment/env.d/<package>.env: Intentic's Android SDK its
   ANDROID_HOME, the Tauri environment its GIO and GSettings paths (_sandbox/sandbox/nix/pkgs). Every shell reads them
   through bin/environment-nix-path.sh and a turn through turnCliEnv, the same way: a name is set only where nothing set
   it already, so the image's or the owner's own value always wins. Read per turn, so a switch needs no restart. */

const ENV_DIR = "/nix/var/nix/profiles/intentic/share/intentic-environment/env.d";
const LINE = /^([A-Z_][A-Z0-9_]*)=(.*)$/;

/** The `NAME=value` lines of an env.d file, the first of a name winning; anything else in it is skipped. Pure. */
export const parseProfileEnv = (text: string): ReadonlyMap<string, string> => {
    const env = new Map<string, string>();
    for (const line of text.split("\n")) {
        const match = LINE.exec(line.trim());
        if (match?.[1] !== undefined && match[2] !== undefined && !env.has(match[1])) {
            env.set(match[1], match[2]);
        }
    }
    return env;
};

/**
 * What the profile's env.d files ask for, less every name `inherited` already sets: the variables a turn adds. Files are
 * read in name order and the first to name a variable wins, as the shells' loop has it. Empty without a profile.
 */
export const nixProfileEnv = async (inherited: Readonly<Record<string, string | undefined>>, dir: string = ENV_DIR) => {
    const files = ((await readdir(dir).catch(undefinedIfMissing)) ?? []).filter((name) => name.endsWith(".env")).toSorted();
    const env = new Map<string, string>();
    for (const file of files) {
        const text = await readFile(join(dir, file), "utf8").catch(undefinedIfMissing);
        for (const [name, value] of parseProfileEnv(text ?? "")) {
            if (inherited[name] === undefined && !env.has(name)) {
                env.set(name, value);
            }
        }
    }
    return Object.fromEntries(env);
};
