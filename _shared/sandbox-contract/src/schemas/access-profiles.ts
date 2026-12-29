import { z } from "zod";
import { entryId } from "./internal.js";
import {
    AccessEndedSchema,
    AccessFoldersSchema,
    type AgentAccess,
    AgentAccessSchema,
    assistantRoleOf,
    AiAccountKeySchema,
    CredentialReachSchema,
    type EditScope,
    EditScopeSchema,
    type Member,
    type MemberAccess,
    memberRunsCommands,
} from "./members.js";
import { GrantedTierSchema, withLegacyTier } from "./shared.js";
import { RevisionSchema, SavedSchema, STALE_WRITE } from "./revisions.js";
import { ToolCeilingSchema } from "./tool-ceiling.js";

// AN ACCESS PROFILE: every limit there is, named and reusable. One shape serves every
// kind of holder: a person holds one instead of answers of their own, a service (schemas/services.ts) holds one to
// narrow what it does for its steward, and a role card is held to every profile whose `roles` lists it. So an intern,
// the marketing bot and the Reviewer card can be pointed at the same thing, and widening what all three may spend is one
// edit. The card-to-profile link lives here, off the workspace, rather than on the card in the tracked roles.json:
// a conversation that could edit the file bounding it would be held to nothing.
// Every answer means what the same field on a roster row means (schemas/members.ts), absent included: absent `areas` is
// the whole workspace, absent credentials every one, absent AI accounts every one, absent tools no limit. `agents`,
// `edit`, `lands` and `assistants` are a person's answers and mean nothing for a service or a card, which drive no
// editor.
// A profile cannot make a maintainer: that tier holds the owner's operating authority and is granted to a person,
// never through something shared.
export const AccessProfileSchema = z.object({
    id: entryId.describe("The profile's id, the name a roster row or a service points at."),
    label: z.string().max(60).optional().describe("What to call it on screen. Absent falls back to the id."),
    brief: z.string().max(200).optional().describe("What this access is for, in one line, so whoever grants it can tell what they are handing over."),
    areas: AccessFoldersSchema.optional().describe(
        "The folders its holders see and their agents work in, each workspace-relative and ending in `/`. Absent means the whole workspace.",
    ),
    agents: AgentAccessSchema.optional().describe(
        "For a person: whether their conversations run agents (off, chat, run, home). Absent means run. A service ignores it.",
    ),
    edit: EditScopeSchema.optional().describe("For a person: where they change files by hand. Absent means nowhere. A service ignores it."),
    lands: z
        .boolean()
        .optional()
        .describe("For a home-only person: whether their home conversation lands its work by itself. Absent means no."),
    credentials: CredentialReachSchema.optional().describe(
        "The connected capabilities and stored secrets its holders' conversations may spend. Absent means every one, including any connected later.",
    ),
    aiAccounts: z
        .array(AiAccountKeySchema)
        .max(500)
        .optional()
        .describe("The AI accounts its holders' turns may run on, `provider:account` or a provider alone. Absent means every one."),
    tools: ToolCeilingSchema.optional().describe("The most its holders' turns' tools may be. Absent means no limit."),
    assistants: z
        .array(entryId)
        .max(50)
        .optional()
        .describe("For a guest who chats: which assistants working in their folders they may talk to; absent means every one that works there. For a home-only person: the one role their assistant wears; absent means an assistant of their own."),
    // Added 2026-11-18, optional: the limits a card held on itself (its shelves, connector lists and folders) moved here.
    roles: z
        .array(entryId)
        .max(100)
        .optional()
        .describe(
            "The role cards held to it: a conversation wearing one reaches no more than this profile allows, whoever it acts for. A card listed by several profiles is held to all of them. Absent holds no card.",
        ),
});
export type AccessProfile = z.infer<typeof AccessProfileSchema>;

// Where a profile listed beside the sandbox's own came from: the sandbox, or the organisation it is bound to, whose
// profiles arrive with its policy (schemas/organisation.ts) and are read-only here.
export const AccessProfileOriginSchema = z.enum(["sandbox", "org"]);
export type AccessProfileOrigin = z.infer<typeof AccessProfileOriginSchema>;

// Who a profile holds: a person whose row names it, a service that does, a role card it lists.
export const AccessHolderSchema = z.object({
    kind: z.enum(["person", "bot", "role"]),
    id: z.string().describe("Their address, or the service's or the card's id."),
    name: z.string().describe("What to call them on screen."),
});
export type AccessHolder = z.infer<typeof AccessHolderSchema>;

export const AccessProfileEntrySchema = AccessProfileSchema.extend({
    origin: AccessProfileOriginSchema.describe("The sandbox's own, or the organisation's, which nobody here can change."),
    // Added 2026-12-27, both optional: a daemon from before names neither.
    holders: z.array(AccessHolderSchema).optional().describe("Everyone it holds: people, then services, then role cards."),
    revision: RevisionSchema.optional().describe("The revision it is stored at: a save made from this copy names it. Absent from a sandbox that keeps none."),
});
export type AccessProfileEntry = z.infer<typeof AccessProfileEntrySchema>;

export const AccessProfilesListSchema = z.object({
    profiles: z.array(AccessProfileEntrySchema).describe("Every profile this sandbox grants: its own, then its organisation's."),
});
export type AccessProfilesList = z.infer<typeof AccessProfilesListSchema>;

export const AccessProfileIdParamSchema = z.object({ id: entryId.describe("Which profile.") });

// A save of the whole profile (schemas/revisions.ts): the profile, and the revision of it the save was made from.
export const AccessProfileWriteSchema = AccessProfileSchema.extend({
    revision: RevisionSchema.optional().describe(
        "The revision this save was made from (`accessProfiles.list`). When the profile has moved since, nothing is written and the refusal carries it as it now stands. Leave it out to write it whatever it holds.",
    ),
});
export type AccessProfileWrite = z.infer<typeof AccessProfileWriteSchema>;

// What a save made from a profile that has moved since is refused with (409): the profile now, or none once removed.
export const AccessProfileConflictSchema = z.object({
    reason: z.literal(STALE_WRITE),
    current: AccessProfileSchema.extend({ revision: RevisionSchema })
        .optional()
        .describe("The profile as it is stored now, at its revision: move the change onto it and save again. Absent when it has been removed since."),
});

// Which of the sandbox's own profiles holds a role card: that one and no other, or none. One write, so a card is never
// left on none between two.
export const AccessProfileHoldSchema = z.object({
    role: entryId.describe("The role card."),
    profile: entryId.optional().describe("The profile to hold it to, taking it off every other of the sandbox's own. Absent holds it to none of them."),
});

// What a profile save answers: each person holding it, with the tier it now makes for them, so the editor can bring the
// platform's copy of their tier along (the daemon reads the profile itself).
export const AccessProfileHolderSchema = z.object({
    email: z.string().describe("Who holds it, lowercased."),
    tier: GrantedTierSchema.exclude(["maintainer"]).describe("The tier the profile makes for them now."),
});
export const AccessProfileSavedSchema = SavedSchema.extend({
    holders: z.array(withLegacyTier(AccessProfileHolderSchema)).describe("The people holding it, with the tier each now has."),
    ended: AccessEndedSchema.optional().describe("What went with the access of those the save lowered. Absent where nothing did."),
});
export type AccessProfileSaved = z.infer<typeof AccessProfileSavedSchema>;

// The fields of a profile that decide a person's access, in the shape `memberAccess` reads a row in.
interface ProfileAccessFields {
    readonly areas?: readonly string[] | undefined;
    readonly agents?: AgentAccess | undefined;
    readonly edit?: EditScope | undefined;
    readonly lands?: boolean | undefined;
}

/**
 * The access a profile gives a person: never managing, `run` when it does not say, and no hand edits for a chatting or
 * home-only one, as a roster row reads (schemas/members.ts `memberAccess`). Its tier is `tierOf` of this.
 */
export const profileAccess = (profile: ProfileAccessFields): MemberAccess => {
    const agents = profile.agents ?? "run";
    const handsOff = agents === "chat" || agents === "home";
    const access: MemberAccess = { manage: false, agents, see: profile.areas, edit: handsOff ? "none" : (profile.edit ?? "none") };
    return profile.lands === true && agents === "home" ? { ...access, lands: true } : access;
};

/**
 * Whether somebody who does not run the sandbox has agents in it that run commands (schemas/members.ts
 * `memberRunsCommands`): by their own access, or, for a person whose assistant wears a role they were given, by the
 * access of that role, which stands in place of theirs. A role no profile lists says nothing, so their own is read.
 */
export const agentsRunCommands = (
    member: Pick<Member, "tier" | "agents" | "tools"> & { readonly assistants?: readonly string[] | undefined },
    profiles: readonly Pick<AccessProfile, "roles" | "tools">[],
): boolean => {
    const role = assistantRoleOf(member);
    const given = role === undefined ? [] : profiles.filter((profile) => profile.roles?.includes(role) === true);
    if (given.length === 0) {
        return memberRunsCommands(member);
    }
    return !(given.some((profile) => profile.tools?.shell === false) && given.some((profile) => profile.tools?.code === false));
};
