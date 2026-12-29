import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { APP_MODULE_MAX_BYTES, moduleFaults } from "@intentic/sandbox-contract/text/app-module";
import { AppNeedsSchema, type FiledApp } from "@intentic/sandbox-contract/text/document-app";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { withRegularFile } from "../../store/plain-files/regular-file.js";
import { inWorktree } from "../../workload/worktree-paths.js";
import type { PageToolsDeps } from "./page-tools.js";

/**
 * The module a document is to be drawn by, read and looked at but never run: only its reader's app runs it, where it is
 * given nothing. Compiling it here tells its writer what is wrong with it before a person sees it.
 */
export const readAppModule = async (
    app: { readonly module: string; readonly needs?: readonly unknown[] | undefined },
    deps: Pick<PageToolsDeps, "cwd" | "placement" | "refusal">,
): Promise<{ readonly app: FiledApp } | { readonly refused: string }> => {
    const needs = AppNeedsSchema.safeParse(app.needs ?? []);
    if (!needs.success) {
        return { refused: `what the app needs is not said right: ${z.prettifyError(needs.error)}` };
    }
    const path = isAbsolute(app.module) ? app.module : resolve(deps.cwd, app.module);
    const withheld = await deps.refusal?.(path);
    if (withheld !== undefined) {
        return { refused: withheld };
    }
    const read = await withRegularFile(inWorktree(path, deps.placement), {}, async (handle, info) =>
        info.size > APP_MODULE_MAX_BYTES ? { tooLarge: info.size } : { bytes: await handle.readFile() },
    ).catch(undefinedIfMissing);
    if (read === undefined) {
        return { refused: `There is no file at ${app.module}.` };
    }
    if ("tooLarge" in read) {
        return { refused: `${app.module} is ${Math.round(read.tooLarge / 1024)} KB; an app's module is at most ${APP_MODULE_MAX_BYTES / 1024} KB.` };
    }
    try {
        const module = await WebAssembly.compile(new Uint8Array(read.bytes));
        const faults = moduleFaults(WebAssembly.Module.imports(module), WebAssembly.Module.exports(module));
        return faults.length > 0 ? { refused: faults.join("\n") } : { app: { module: read.bytes.toString("base64"), needs: needs.data } };
    } catch (error) {
        return { refused: `${app.module} is not a WebAssembly module: ${errorMessage(error)}` };
    }
};
