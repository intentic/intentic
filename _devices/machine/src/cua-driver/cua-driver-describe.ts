import { stat } from "node:fs/promises";
import { CUA_DRIVER_MAC_APP, CUA_DRIVER_VERSION, findCuaDriver } from "@intentic/desktop-automation";
import { undefinedIfMissing } from "@intentic/base/errors";
import { runProcess } from "../sync/exec.js";
import { versionOf } from "./cua-driver-install.js";

/* The line `describe` adds about cua-driver (2026-11-30): which one answers here, or that none does and whose it is to
   install, so a model reads why ui_elements is refused before it reaches for curl | bash. */

export interface CuaDriverFound {
    readonly path: string;
    readonly version: string | undefined;
}

const OWNER_INSTALLS = `Installing it is the owner's: \`intentic-machine cua-driver install\`, run on this computer, downloads the version Intentic pins (${CUA_DRIVER_VERSION}) from GitHub, checks its sha256 and installs it for this agent. Run it yourself only when the owner asks you to.`;

const MAC_GRANTS = `On macOS it works only with two switches on in System Settings › Privacy & Security, both for "CuaDriver" (${CUA_DRIVER_MAC_APP}): Accessibility, and Screen Recording (Screen & System Audio Recording on macOS 15 and later). They are the owner's to turn on; a tool refused for want of one names it. Untested by Intentic on a Mac.`;

// Pure: the found copy (the one desktop-automation would run) and the platform.
const cuaDriverLines = (found: CuaDriverFound | undefined, platform: NodeJS.Platform): string[] => {
    if (platform === "win32") {
        return [];
    }
    const needs = platform === "darwin" ? "every screen tool here but the screenshot" : "ui_elements and ui_act";
    if (found === undefined) {
        return [`cua-driver: none is installed, so ${needs} are refused on this computer; use screenshots and coordinates. ${OWNER_INSTALLS}`];
    }
    const which = found.version === undefined ? `a cua-driver that does not answer --version at ${found.path}` : `cua-driver ${found.version} at ${found.path}`;
    const pinned = found.version === CUA_DRIVER_VERSION;
    return [
        `cua-driver: ${which}, which ${needs} go through.${pinned ? "" : ` It is not the version Intentic pins and measured (${CUA_DRIVER_VERSION}); some answers may differ. ${OWNER_INSTALLS}`}`,
        ...(platform === "darwin" ? [MAC_GRANTS] : []),
    ];
};

// Cached per binary signature `(path, size, mtimeMs)` so repeated `describe` calls don't spawn `cua-driver --version`.
let cachedVersion: { readonly signature: string; readonly version: Promise<string | undefined> } | undefined;

const readCuaVersion = async (path: string): Promise<string | undefined> => {
    const info = await stat(path).catch(undefinedIfMissing);
    const signature = info === undefined ? undefined : `${path}:${info.size}:${info.mtimeMs}`;
    if (signature !== undefined && cachedVersion?.signature === signature) {
        return await cachedVersion.version;
    }
    const version = versionOf({ run: async (command, args) => await runProcess(command, args, { timeoutMs: 10_000 }) }, path);
    if (signature !== undefined) {
        cachedVersion = { signature, version };
    }
    return await version;
};

// What desktop-automation would run here, and what it answers.
const readCuaDriver = async (): Promise<CuaDriverFound | undefined> => {
    if (process.platform === "win32") {
        return undefined;
    }
    const path = findCuaDriver(process.env);
    return path === undefined ? undefined : { path, version: await readCuaVersion(path) };
};

export const describeCuaDriver = async (): Promise<string[]> =>
    process.platform === "win32" ? [] : cuaDriverLines(await readCuaDriver(), process.platform);
