import { z } from "zod";
import { AccessProfileSchema } from "./access-profiles.js";
import { PRESET_GROUPS, type PresetGroup, PresetGroupSchema } from "./compliance.js";
import { AiAccountKeySchema } from "./members.js";
import { PhoneRuleSchema } from "./phone-rules.js";
import { SealModeSchema } from "./seal.js";
import { ToolCeilingSchema } from "./tool-ceiling.js";

// An ORGANISATION'S POLICY as a sandbox holds it. A sandbox that belongs to an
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

// THE ORGANISATION'S CEILING: one more limit in every turn of a bound sandbox, the owner's included.
// Only what means the same in every sandbox: tool shelves, and the AI accounts a turn may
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

// Who may open a terminal in a bound sandbox, which is a shell over all of it, the files its settings live in included:
// the organisation's admins alone, or everyone with Full access, as in a personal sandbox (what a policy that says
// nothing means).
export const OrgTerminalSchema = z.enum(["admins", "full-access"]);
export type OrgTerminal = z.infer<typeof OrgTerminalSchema>;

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
    terminal: OrgTerminalSchema.optional().describe("Who may open a terminal in a bound sandbox. Absent is everyone with Full access."),
    // Private conversations (seal.ts): the house rule every bound sandbox holds, and whether opening one without asking
    // needs a second person. Optional like the rest: a policy stored before it fixes neither.
    conversations: OrgConversationsSchema.optional().describe("Who reads whose conversations in every bound sandbox, and how one is opened without asking."),
    // Held on every phone whose rules a bound sandbox keeps, beside the phone's own and changed by nobody there
    // (phone-rules.ts). A phone the sandbox does not manage holds them as far as its user leaves them on.
    phoneRules: z.array(PhoneRuleSchema).max(20).optional().describe("Phone rules every phone of a bound sandbox holds as well as its own."),
});
export type OrgPolicyRules = z.infer<typeof OrgPolicyRulesSchema>;

/* ASKING THE ORGANISATION (2026-12-26). What a policy holds, a person or an agent may ask for: the ask goes to the
 * organisation's admins on the platform, and their answer comes back with the policy. */

// `hour` and `sandbox` open the section in the sandbox that asked, `everyone` opens it in the organisation's policy.
// `once` carries out the one thing an agent's card asked for and opens nothing.
export const OrgAskAnswerSchema = z.enum(["once", "hour", "sandbox", "everyone", "declined"]);
export type OrgAskAnswer = z.infer<typeof OrgAskAnswerSchema>;

export const OrgAskSchema = z.object({
    id: z.string().min(1).max(64),
    section: OrgSectionSchema,
    // The agent's card this is about; absent for a person asking to have the section opened.
    need: z.string().min(1).max(64).optional(),
    title: z.string().min(1).max(200).describe("What is asked for, in one line."),
    why: z.string().max(280).optional().describe("The asker's own words on why."),
    by: z.string().max(320).describe("Who asked, by address."),
    at: z.string().describe("When it was asked (ISO)."),
    answer: OrgAskAnswerSchema.optional().describe("The admin's answer. Absent while it waits."),
    answeredBy: z.string().max(320).optional(),
    answeredAt: z.string().optional(),
    note: z.string().max(280).optional().describe("What the admin said with the answer."),
    until: z.string().optional().describe("When what an `hour` opened closes again (ISO)."),
});
export type OrgAsk = z.infer<typeof OrgAskSchema>;

// The answers an admin may give one ask: a person's ask is for a section, so there is no single thing to allow once.
export const orgAskAnswers = (ask: Pick<OrgAsk, "need">): readonly OrgAskAnswer[] =>
    ask.need === undefined ? ["hour", "sandbox", "everyone", "declined"] : ["once", "sandbox", "everyone", "declined"];

// A section opened in one sandbox by an admin's answer; without `until` it stays open there until an admin ends it.
export const OrgAllowanceSchema = z.object({ section: OrgSectionSchema, until: z.string().optional() });
export type OrgAllowance = z.infer<typeof OrgAllowanceSchema>;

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
    // (2026-12-26) Who runs the sandbox for the organisation, by address, and which of them it counts as its owner
    // (sandbox daemon org/org-ownership.ts). Computed by the platform, never edited, and never shown by GET /org/policy.
    admins: z.array(z.string().max(320)).max(200).optional(),
    owner: z.string().max(320).optional(),
    // What admins opened in this sandbox alone, and what was asked from it: every ask still waiting, and the ones
    // answered lately.
    allowed: z.array(OrgAllowanceSchema).max(100).optional(),
    asks: z.array(OrgAskSchema).max(100).optional(),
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
        admin: z
            .boolean()
            .optional()
            .describe("The person asking is an admin of the organisation: what it holds here is theirs to change, and is not refused them."),
        joined: z
            .boolean()
            .optional()
            .describe("Whether the organisation's admins can open and run this sandbox. False until its owner lets them in; absent from an older sandbox."),
    }),
]);
export type OrgPolicyState = z.infer<typeof OrgPolicyStateSchema>;

/** The policy as it stands at `now`: the sections an admin opened in this sandbox, for as long as they are open. */
export const orgPolicyAt = (policy: OrgPolicy, now: number): OrgPolicy => {
    const open = (policy.allowed ?? []).filter(({ until }) => until === undefined || Date.parse(until) > now);
    return open.length === 0 ? policy : { ...policy, sections: { ...policy.sections, ...Object.fromEntries(open.map(({ section }) => [section, "open"])) } };
};

/** When the next opened section closes, or undefined when none is due to. */
export const orgNextClose = (policy: OrgPolicy | undefined, now: number): number | undefined => {
    const due = (policy?.allowed ?? []).flatMap(({ until }) => (until === undefined || Date.parse(until) <= now ? [] : [Date.parse(until)]));
    return due.length === 0 ? undefined : Math.min(...due);
};

/** Whether this address administers the organisation whose policy it is. */
export const orgAdministers = (policy: Pick<OrgPolicy, "admins"> | undefined, email: string | undefined): boolean =>
    email !== undefined && policy?.admins?.some((admin) => admin.toLowerCase() === email.toLowerCase()) === true;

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
