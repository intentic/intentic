import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import type { StackConfig } from "@intentic/sandbox-contract/schemas/device-stacks";

const CONFIG_BYTES = 256 * 1024;

// A quoted value can span lines, even lines that look like assignments themselves. Keep only the left-hand names.
// If a quote never closes (including at the byte limit), nothing after it is another variable.
export const envNames = (text: string): string[] => {
    const names = new Set<string>();
    let quote: string | undefined;
    for (const line of text.split(/\r?\n/)) {
        let start = 0;
        if (quote === undefined) {
            const assignment = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*/.exec(line);
            if (assignment?.[1] === undefined) {
                continue;
            }
            names.add(assignment[1]);
            const first = line[assignment[0].length];
            if (first !== '"' && first !== "'") {
                continue;
            }
            quote = first;
            start = assignment[0].length + 1;
        }
        for (let i = start; i < line.length; i++) {
            if (line[i] === quote && line[i - 1] !== "\\") {
                quote = undefined;
                break;
            }
        }
    }
    return [...names];
};

// File names come only from the project's labels. Skip missing files (including paths from the other side of WSL),
// links and special files. Never follow a compose file that has been replaced with a link to the stack's secrets.
const readConfig = async (path: string) => {
    if (!isAbsolute(path)) {
        return undefined;
    }
    // Windows lacks O_NOFOLLOW. Check the directory entry itself and compare it with the opened file before reading.
    // allow(silent-catch): a missing or inaccessible file cannot be shown on this machine
    const named = await lstat(path).catch(() => undefined);
    if (!named?.isFile()) {
        return undefined;
    }
    // allow(silent-catch): only files that still exist and can be opened here are available to the inspector
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.nlink > 1 || info.dev !== named.dev || info.ino !== named.ino) {
            return undefined;
        }
        const buffer = Buffer.alloc(CONFIG_BYTES + 1);
        const { bytesRead } = await handle.read(buffer);
        const truncated = bytesRead > CONFIG_BYTES;
        const text = new TextDecoder().decode(buffer.subarray(0, Math.min(bytesRead, CONFIG_BYTES)), { stream: truncated });
        return { path, text, truncated };
    } finally {
        await handle.close();
    }
};

export const stackConfig = async (configFiles: readonly string[], workingDir: string | undefined): Promise<StackConfig> => {
    const files: StackConfig["files"] = [];
    for (const path of new Set(configFiles)) {
        // Even a project that lists .env as a compose input may never return it as text.
        if (basename(path).replace(/[. ]+$/, "").toLowerCase() === ".env") {
            continue;
        }
        // in order: keep one open file and one read buffer at a time, in compose's override order
        const file = await readConfig(path);
        if (file !== undefined) {
            files.push(file);
        }
    }
    const env = workingDir === undefined ? undefined : await readConfig(join(workingDir, ".env"));
    return { files, env: env === undefined ? [] : [{ path: env.path, names: envNames(env.text) }] };
};
