/* `webq cache`: what the shared cache holds and the one switch that empties it. */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { toolHome } from "@intentic/agent-cli/env";
import { buildCommand, type CommandContext } from "@stricli/core";
import { cacheClear } from "../lib/cache.js";
import { cacheDir } from "../lib/env.js";

export const cacheCommand = buildCommand({
    docs: { brief: "Show the shared fetch cache; --clear empties it" },
    parameters: {
        flags: {
            clear: { kind: "boolean", default: false, brief: "Delete every cached fetch" },
        },
        positional: { kind: "tuple", parameters: [] },
    },
    async func(this: CommandContext, flags: { readonly clear: boolean }) {
        if (flags.clear) {
            await cacheClear();
            this.process.stdout.write("cache cleared\n");
            return;
        }
        const { entries, bytes } = await measure(cacheDir());
        this.process.stdout.write(`webq home: ${toolHome("webq")}\ncache: ${entries} entries, ${(bytes / 1024 / 1024).toFixed(1)} MiB\n`);
    },
});

const measure = async (dir: string): Promise<{ entries: number; bytes: number }> => {
    // No cache yet reads as an empty one.
    const paths = await readdir(dir, { recursive: true }).catch((): string[] => []);
    const files = (await Promise.all(paths.map((path) => stat(join(dir, path)).catch(() => undefined)))).filter((info) => info?.isFile() === true);
    return { entries: files.length, bytes: files.reduce((sum, info) => sum + (info?.size ?? 0), 0) };
};
