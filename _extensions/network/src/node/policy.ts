import { parseRecordKey } from "@intentic/network-protocol";
import { z } from "zod";
import { ROLE_SETTING_FIELDS } from "./roles/role-settings.js";

/* WHAT IS PUBLISHED HOW. Three kinds of envelope, by the type of the record key their record derives (`keyOf`; for a
   DeleteAction, the key it takes down, so withdrawing a post goes the way the post went, undoing a like the way the like
   did):
   - authored content (a post, an article, a comment, the profile): only on a person's yes in the approvals queue, as v1
     publishing, with a passkey co-signature offered, or required when the owner's `requirePasskey` says so;
   - interactions (a like, a share, a follow, and taking one back): as the owner's `interactions` setting says, through
     the approvals queue (`approve`, the default) or at once (`auto`);
   - the catalog (`DataCatalog/self`): the node's own, written by itself whenever the types it holds change, never asked
     for by anyone.
   Any other type, a one-off and a DeleteAction of one envelope are filed for a yes too: nothing is published by default. */

const AUTHORED_TYPES: ReadonlySet<string> = new Set([`SocialMediaPosting`, `Article`, `BlogPosting`, `Comment`, `Person`]);
const INTERACTION_TYPES: ReadonlySet<string> = new Set([`LikeAction`, `ShareAction`, `FollowAction`]);
const CATALOG_TYPE = `DataCatalog`;

// The node's settings among the extension's (`contributes.settings`), with the roles it plays for others
// (roles/role-settings.ts): a value the owner set wrong reads as its default.
export const NodeSettingsSchema = z.object({
    interactions: z.enum([`approve`, `auto`]).catch(`approve`).default(`approve`),
    requirePasskey: z.boolean().catch(false).default(false),
    catalogKeywords: z.string().max(1000).catch(``).default(``),
    catalogLanguages: z.string().max(200).catch(``).default(``),
    ...ROLE_SETTING_FIELDS,
});
export type NodeSettings = z.infer<typeof NodeSettingsSchema>;
export const nodeSettingsOf = (values: Readonly<Record<string, string | number | boolean>>): NodeSettings => NodeSettingsSchema.parse(values);

export type EntryKind = `authored` | `interaction` | `catalog` | `other`;

export const kindOf = (key: string | undefined): EntryKind => {
    const type = (key === undefined ? undefined : parseRecordKey(key)?.type) ?? ``;
    if (AUTHORED_TYPES.has(type)) {
        return `authored`;
    }
    if (INTERACTION_TYPES.has(type)) {
        return `interaction`;
    }
    return type === CATALOG_TYPE ? `catalog` : `other`;
};

// How a choice is published: filed for a person's yes, written at once, or refused as the node's own to write.
export type Route = `approve` | `auto` | `node-only`;

export const routeOf = (key: string | undefined, settings: Pick<NodeSettings, `interactions`>): Route => {
    const kind = kindOf(key);
    if (kind === `catalog`) {
        return `node-only`;
    }
    return kind === `interaction` && settings.interactions === `auto` ? `auto` : `approve`;
};
