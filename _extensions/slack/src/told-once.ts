import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import type { GatewayCtx } from "@intentic/connector-runtime";
import { z } from "zod";

// What an app's owner is told about the app itself, a setting or a permission it was made without: once per app rather
// than at every connect, through the listener's failure report (the Slack automations' last run, and Activity).

const ToldSchema = z.array(z.string());

const digestOf = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 16);

/** Says `notice` once per app: `file` keeps the apps already told, as digests of the `token` that stands for each. */
export const tellOnce = async (ctx: GatewayCtx, file: string, token: string, notice: () => string | Promise<string>): Promise<void> => {
    const path = join(ctx.api.stateDir, file);
    // no file yet is nobody told yet
    const told = parseJsonWith(await readFile(path, "utf8").catch(() => "[]"), ToldSchema) ?? [];
    const digest = digestOf(token);
    if (told.includes(digest)) {
        return;
    }
    await ctx.daemon.failure(await notice());
    await writeFile(path, JSON.stringify([...told, digest]));
};
