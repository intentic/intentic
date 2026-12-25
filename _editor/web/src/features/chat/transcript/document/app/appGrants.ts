import { AppNeedsSchema } from "@intentic/sandbox-contract/text/document-app";
import { z } from "zod";
import { documentAppsKey, storedJson, storeJson } from "../../../../../app/storage/browserStorage";

// What a reader let each document's app do, and what that app kept, by the document: this browser's alone, since allowing
// is said on the screen in front of its reader. Per sandbox, the newest first.

const KEEP = 24;

const GrantSchema = z.object({
    /** All it was asked for, by `needKey`: an app drawn again that needs more is asked about again. */
    asked: z.array(z.string()),
    allowed: AppNeedsSchema,
    kept: z.string().optional(),
});
export type AppGrant = z.infer<typeof GrantSchema>;
const GrantsSchema = z.array(z.tuple([z.string(), GrantSchema]));

export const NOTHING_ASKED: AppGrant = { asked: [], allowed: [] };

const grantsIn = (sandboxId: string): readonly (readonly [string, AppGrant])[] => storedJson(documentAppsKey(sandboxId), GrantsSchema) ?? [];

/** What the document filed under `key` was allowed; nothing for one never asked about, and for no sandbox. */
export const grantOf = (sandboxId: string | undefined, key: string): AppGrant =>
    (sandboxId === undefined ? undefined : grantsIn(sandboxId).find(([held]) => held === key)?.[1]) ?? NOTHING_ASKED;

export const holdGrant = (sandboxId: string | undefined, key: string, grant: AppGrant): void => {
    if (sandboxId !== undefined) {
        storeJson(documentAppsKey(sandboxId), [[key, grant], ...grantsIn(sandboxId).filter(([held]) => held !== key)].slice(0, KEEP));
    }
};
