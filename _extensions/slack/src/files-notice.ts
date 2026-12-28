import type { GatewayCtx } from "@intentic/connector-runtime";
import { FILES_SCOPE, FILES_UNREADABLE_NOTICE } from "./app-manifest.js";
import { tellOnce } from "./told-once.js";

// (2026-12-28) A Slack app made before the manifest asked for FILES_SCOPE answers as it always did but cannot open what
// people send it, and Slack grants the permission only when a person installs the app again; its owner is told so once,
// with the steps. The agent meets the same refusal on files.info, and the Slack skill says what it means.

// The apps already told, as digests of their bot tokens.
export const FILES_TOLD_FILE = "files-scope-told.json";

/** Says once that an app without FILES_SCOPE cannot open files; nothing where it has it, or Slack did not say. */
export const tellFilesUnreadable = async (ctx: GatewayCtx, botToken: string, scopes: readonly string[] | undefined): Promise<void> => {
    if (scopes !== undefined && !scopes.includes(FILES_SCOPE)) {
        await tellOnce(ctx, FILES_TOLD_FILE, botToken, () => FILES_UNREADABLE_NOTICE);
    }
};
