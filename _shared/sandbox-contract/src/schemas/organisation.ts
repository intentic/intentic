import { z } from "zod";
import { AccessProfileSchema } from "./access-profiles.js";
import { PRESET_GROUPS, type PresetGroup, PresetGroupSchema } from "./compliance.js";
import { AiAccountKeySchema } from "./members.js";
import { PhoneRuleSchema } from "./phone-rules.js";
import { SealModeSchema } from "./seal.js";
import { ToolCeilingSchema } from "./tool-ceiling.js";

// An ORGANISATION'S POLICY as a sandbox holds it (docs/architecture/organisations.md). A sandbox that belongs to an
// organisation is handed this by the platform it is registered with; a personal sandbox never holds one, and nothing
// here applies to it. The daemon is the enforcing copy: a section the policy locks is refused at the daemon's own
// middleware for every caller, the owner and the agent included, and the editor only draws what the daemon says.

// The parts of a sandbox an organisation can take out of its members' hands. Each is a section of the editor's sandbox
// hub (sandboxNav.ts) except `updates`, which is the auto-update switch on Overview. Which daemon routes each one
// covers is policy/org-locks.ts, beside the refusal that reads it.
export const ORG_SECTIONS = [
    "models",
    "agent",
    "environment",
    "secrets",
    "data-protection",
    "extensions",
    "access",
    "areas",
    // The Roles section. Its id predates the name (personas were renamed roles on 2026-11-18) and stays: organisations'
    // stored policies name it, and a daemon from before reads a section it does not know as a broken policy.
    "personas",
    "updates",
] as const;
export const OrgSectionSchema = z.enum(ORG_SECTIONS);
export type OrgSection = z.infer<typeof OrgSectionSchema>;

// `open`: as in a personal sandbox. `locked`: readable, every change refused. `hidden`: locked, and the editor does not
// show the section at all. Hidden is a fence on what people are shown, not on what the sandbox reads: the agent still
// uses the secrets of a hidden Secrets section, and a read route answers as it always did.
export const OrgSectionModeSchema = z.enum(["open", "locked", "hidden"]);
export type OrgSectionMode = z.infer<typeof OrgSectionModeSchema>;

// THE ORGANISATION'S CEILING: one more limit in every turn of a bound sandbox, the owner's included
// (docs/architecture/access.md). Only what means the same in every sandbox: tool shelves, and the AI accounts a turn may
// run on, by provider (`claude`) or by one provider's account. Connections and areas are each sandbox's own ids, so an
// organisation holds those through the profiles it hands out instead.
export const OrgCeilingSchema = z.object({
    tools: ToolCeilingSchema.optional().describe("The most any turn's tools may be, shelf by shelf. Absent means no limit."),
    aiAccounts: z
        .array(AiAccountKeySchema)
        .max(100)
        .optional()
        .describe("The AI accounts any turn may run on, a provider alone or `provider:account`. Absent means every one."),
});
export type OrgCeiling = z.infer<typeof OrgCeilingSchema>;

// How an organisation holds private conversations in its sandboxes: `mode` fixes the house rule (absent leaves it to each
// sandbox), `twoPerson` makes an opening without asking wait for a second person with Full access.
export const OrgConversationsSchema = z.object({
    mode: SealModeSchema.optional().describe("The house rule every bound sandbox holds. Absent leaves it to each sandbox."),
    twoPerson: z
        .boolean()
        .optional()
        .describe("Opening a private conversation without asking needs a second person with Full access to agree, besides the owner."),
});
export type OrgConversations = z.infer<typeof OrgConversationsSchema>;

// Omitted policy sections stay open. preset pins effective settings and refuses undoing writes, regardless of underlying files.
// Unknown preset groups are skipped/reported as unenforced so newer policies still reach older daemons; the platform validates saved names.
// membersOnly fences roster grants/removals by organisation membership, excluding the owner who is not a roster entry.
// Both fields remain optional for stored-policy compatibility: absence means no pins and an open roster.
export const OrgPolicyRulesSchema = z.object({
    sections: z
        .partialRecord(OrgSectionSchema, OrgSectionModeSchema)
        .default({})
        .describe("How each section is held. A section left out is open."),
    preset: z
        .array(z.string().min(1).max(40))
        .max(40)
        .optional()
        .describe(`Public-office preset groups every bound sandbox is held to (${PRESET_GROUPS.join(", ")}). Unknown names are skipped.`),
    membersOnly: z
        .boolean()
        .optional()
        .describe("Only the organisation's members may be on a bound sandbox's roster; removing someone from the organisation removes them everywhere."),
    // Listed in every bound sandbox beside its own profiles, read-only there; a local profile cannot take one's id.
    // Optional like the rest, so a policy stored before them hands out none.
    profiles: z
        .array(AccessProfileSchema)
        .max(50)
        .optional()
        .describe("Access profiles every bound sandbox may grant, read-only there. Areas and connections they name are each sandbox's own ids."),
    ceiling: OrgCeilingSchema.optional().describe("What no turn in a bound sandbox may exceed, the owner's included."),
    // Private conversations (seal.ts): the house rule every bound sandbox holds, and whether opening one without asking
    // needs a second person. Optional like the rest: a policy stored before it fixes neither.
    conversations: OrgConversationsSchema.optional().describe("Who reads whose conversations in every bound sandbox, and how one is opened without asking."),
    // Held on every phone whose rules a bound sandbox keeps, beside the phone's own and changed by nobody there
    // (phone-rules.ts). A phone the sandbox does not manage holds them as far as its user leaves them on.
    phoneRules: z.array(PhoneRuleSchema).max(20).optional().describe("Phone rules every phone of a bound sandbox holds as well as its own."),
});
export type OrgPolicyRules = z.infer<typeof OrgPolicyRulesSchema>;

// The rules as one sandbox receives them: whose they are and which edition. `version` only grows on the platform; the
// daemon reports the edition it holds back, which is how the organisation's console tells applied from pending.
// `people` is computed by the platform, never edited: the organisation's members, each as the sha256 of
// orgPersonPreimage, sent only while `membersOnly` is on, so a daemon can test an address without being handed the
// staff list in clear. A policy with `membersOnly` and no `people` fences nothing: no list is not an empty list.
export const OrgPolicySchema = OrgPolicyRulesSchema.extend({
    orgId: z.string().min(1).max(64),
    orgName: z.string().min(1).max(120),
    version: z.number().int().min(1),
    people: z.array(z.string().regex(/^[0-9a-f]{64}$/u)).max(10_000).optional(),
});
export type OrgPolicy = z.infer<typeof OrgPolicySchema>;

// What the daemon answers the editor about it (GET /org/policy): unbound, or bound with the policy it enforces and
// when it last heard from the platform about it. `provisional` is a held file that could not be read: every section is
// held read-only until the platform answers, since a bound sandbox must not open up because its record broke.
// `unenforced` names preset groups the policy pins that this daemon does not know.
export const OrgPolicyStateSchema = z.discriminatedUnion("bound", [
    z.object({ bound: z.literal(false) }),
    z.object({
        bound: z.literal(true),
        policy: OrgPolicySchema,
        receivedAt: z.string().describe("When this edition arrived (ISO)."),
        provisional: z.boolean().optional(),
        unenforced: z.array(z.string()).optional(),
    }),
]);
export type OrgPolicyState = z.infer<typeof OrgPolicyStateSchema>;

// How a policy holds one section; anything it does not name is open.
export const orgSectionMode = (policy: Pick<OrgPolicy, "sections"> | undefined, section: OrgSection): OrgSectionMode =>
    policy?.sections[section] ?? "open";

// The preset groups a policy pins that this build knows, in the contract's order; none for a personal sandbox. A policy
// stored before pins existed has no `preset` at all.
export const orgPinnedGroups = (policy: Partial<Pick<OrgPolicy, "preset">> | undefined): PresetGroup[] =>
    PRESET_GROUPS.filter((group) => policy?.preset?.includes(group) === true);

// The names a policy pins that this build does not know.
export const orgUnknownPins = (policy: Partial<Pick<OrgPolicy, "preset">> | undefined): string[] =>
    (policy?.preset ?? []).filter((name) => !PresetGroupSchema.safeParse(name).success);

// What both sides hash (sha256, hex) to name one member of one organisation in `people`: salted with the organisation's
// id, so the same address in two organisations does not read as the same digest.
export const orgPersonPreimage = (orgId: string, email: string): string => `intentic-org-person:${orgId}:${email.trim().toLowerCase()}`;
