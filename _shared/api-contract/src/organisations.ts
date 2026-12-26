import { OrgAskAnswerSchema, OrgAskSchema, OrgPolicyRulesSchema, OrgSectionSchema } from "@intentic/sandbox-contract/schemas/organisation";
import { PresetGroupSchema } from "@intentic/sandbox-contract/schemas/compliance";
import { oc } from "@orpc/contract";
import { z } from "zod";

/* ORGANISATIONS: a set of people and the sandboxes they run, under one policy an
 * organisation admin writes. A personal sandbox belongs to none and none of this touches it. The platform keeps the
 * policy and its edition; each bound sandbox's daemon fetches it over its connect token (the ingress `orgPolicy`) and
 * is the copy that enforces it. */

// `admin` writes the policy, the roster and which sandboxes are bound; `member` is listed, which is what later phases
// provision sandbox access from. A string at rest, so a third role is a contract change, not a migration.
export const OrgRoleSchema = z.enum(["admin", "member"]);
export type OrgRole = z.infer<typeof OrgRoleSchema>;

export const OrgSummarySchema = z.object({
    id: z.string(),
    name: z.string(),
    // The caller's own role in it.
    role: OrgRoleSchema,
    sandboxCount: z.number().int(),
    // How many asks wait for an answer, for an admin; absent for a member and from an older platform.
    waiting: z.number().int().optional(),
});

export const OrgMemberSchema = z.object({
    email: z.string(),
    role: OrgRoleSchema,
    addedAt: z.string(),
});
export type OrgMember = z.infer<typeof OrgMemberSchema>;

export const OrgSandboxSchema = z.object({
    id: z.string(),
    name: z.string(),
    ownerEmail: z.string(),
    // When its daemon last announced; absent for one that never has.
    lastSeenAt: z.string().optional(),
    // The policy edition its daemon last said it holds; behind the organisation's own edition means not yet applied.
    policyApplied: z.number().int().optional(),
    // When its daemon last came back holding less of the policy than it had reported (its held copy deleted, broken or
    // restored from an older one) and was sent it again; absent for one that never has.
    policyResetAt: z.string().optional(),
    // (2026-12-26) Set on a cloud sandbox: whose account its machine is paid from, `ownerEmail`. Every other one costs
    // the organisation's people nothing here, and whose account it is under does not matter to them.
    cloud: z.boolean().optional(),
    // Whether every admin can open and run it: false until its owner lets them in from the sandbox itself.
    joined: z.boolean().optional(),
    // The sections an admin's answer opened in this sandbox alone; `askId` is what ends one.
    opened: z.array(z.object({ askId: z.string(), section: OrgSectionSchema, until: z.string().optional() })).optional(),
});
export type OrgSandbox = z.infer<typeof OrgSandboxSchema>;

// (2026-12-26) What somebody in one of its sandboxes, or an agent there, asks its admins for.
export const OrgConsoleAskSchema = OrgAskSchema.extend({ sandboxId: z.string(), sandboxName: z.string() });
export type OrgConsoleAsk = z.infer<typeof OrgConsoleAskSchema>;

// (2026-12-26) A key an install stick carries, so that each computer installed from it runs a sandbox of this
// organisation. Never the key itself: that is answered once, when it is made.
export const OrgInstallKeySchema = z.object({
    id: z.string(),
    madeBy: z.string(),
    createdAt: z.string(),
    lastUsedAt: z.string().optional(),
    // How many of the organisation's sandboxes it brought up.
    computers: z.number().int(),
});
export type OrgInstallKey = z.infer<typeof OrgInstallKeySchema>;

// `intentic-organisation.json` on the stick, which Intentic OS reads: _hosts/os/image/root/usr/lib/os/enroll.
export const OrgInstallFileSchema = z.object({ platform: z.url(), key: z.string() });
export type OrgInstallFile = z.infer<typeof OrgInstallFileSchema>;

// One organisation as its console reads it. `members`, `sandboxes` and `installKeys` are an admin's to see; a member is shown the
// policy their sandboxes are held to and nothing about anyone else.
export const OrgDetailSchema = z.object({
    id: z.string(),
    name: z.string(),
    role: OrgRoleSchema,
    policy: OrgPolicyRulesSchema,
    policyVersion: z.number().int().min(1),
    members: z.array(OrgMemberSchema).optional(),
    sandboxes: z.array(OrgSandboxSchema).optional(),
    installKeys: z.array(OrgInstallKeySchema).optional(),
    // An admin's: every ask still waiting, oldest first, then the ones answered lately, newest first.
    asks: z.array(OrgConsoleAskSchema).optional(),
});
export type OrgDetail = z.infer<typeof OrgDetailSchema>;

export const OrgListSchema = z.object({
    orgs: z.array(OrgSummarySchema),
    // Whether this platform lets the caller start a new organisation (config `orgs.creation`).
    canCreate: z.boolean(),
});
export type OrgList = z.infer<typeof OrgListSchema>;

const orgIdInput = z.object({ orgId: z.string().min(1) });
const OrgNameSchema = z.string().trim().min(2).max(120);

export const orgContract = {
    list: oc.route({ method: "GET", path: "/org" }).output(OrgListSchema),
    create: oc
        .route({ method: "POST", path: "/org/create" })
        .input(z.object({ name: OrgNameSchema }))
        .output(OrgDetailSchema),
    get: oc.route({ method: "POST", path: "/org/get" }).input(orgIdInput).output(OrgDetailSchema),
    // A new edition of the rules. `expectedVersion` is the edition the admin edited, so two admins saving at once
    // cannot silently undo each other: the second is answered CONFLICT and reloads.
    // The pinned preset groups are checked against this build's here, where an admin saves them; the policy as a daemon
    // reads it takes any name, so a group a newer platform adds never stops a policy reaching an older daemon.
    setPolicy: oc
        .route({ method: "POST", path: "/org/policy" })
        .input(
            orgIdInput.extend({
                rules: OrgPolicyRulesSchema.extend({ preset: z.array(PresetGroupSchema).max(20).optional() }).refine(
                    (rules) => new Set(rules.profiles?.map((profile) => profile.id)).size === (rules.profiles?.length ?? 0),
                    { message: "Profile ids must be unique", path: ["profiles"] },
                ),
                expectedVersion: z.number().int().min(1),
            }),
        )
        .output(OrgDetailSchema),
    addMember: oc
        .route({ method: "POST", path: "/org/member/add" })
        .input(orgIdInput.extend({ email: z.email(), role: OrgRoleSchema }))
        .output(OrgDetailSchema),
    removeMember: oc
        .route({ method: "POST", path: "/org/member/remove" })
        .input(orgIdInput.extend({ email: z.string().min(3) }))
        // A departing admin no longer has an organisation to display; their successful removal answers null.
        .output(OrgDetailSchema.nullable()),
    // Gives a sandbox to the organisation, whose admins then run it. Its owner must be an admin of the organisation and
    // the one asking, so it is never done to a sandbox by somebody else.
    bindSandbox: oc
        .route({ method: "POST", path: "/org/sandbox/bind" })
        .input(orgIdInput.extend({ sandboxId: z.string().min(1) }))
        .output(OrgDetailSchema),
    // Back to personal, to the admin whose account it is under (`ownerEmail`): the daemon drops the policy at its next
    // fetch.
    unbindSandbox: oc
        .route({ method: "POST", path: "/org/sandbox/unbind" })
        .input(orgIdInput.extend({ sandboxId: z.string().min(1) }))
        .output(OrgDetailSchema),
    // Answers an ask. `everyone` opens the section in the policy itself; the others touch only the sandbox that asked.
    // CONFLICT when another admin answered it first.
    answerAsk: oc
        .route({ method: "POST", path: "/org/ask/answer" })
        .input(orgIdInput.extend({ askId: z.string().min(1), answer: OrgAskAnswerSchema, note: z.string().trim().max(280).optional() }))
        .output(OrgDetailSchema),
    // Closes a section an earlier answer opened in one sandbox.
    endAsk: oc
        .route({ method: "POST", path: "/org/ask/end" })
        .input(orgIdInput.extend({ askId: z.string().min(1) }))
        .output(OrgDetailSchema),
    // The one time the key is seen: the file to put on the stick. Every sandbox it brings up is the organisation's.
    makeInstallKey: oc
        .route({ method: "POST", path: "/org/install-key/make" })
        .input(orgIdInput)
        .output(z.object({ file: OrgInstallFileSchema, org: OrgDetailSchema })),
    // Sticks carrying it stop working; the sandboxes it brought up stay the organisation's.
    revokeInstallKey: oc
        .route({ method: "POST", path: "/org/install-key/revoke" })
        .input(orgIdInput.extend({ keyId: z.string().min(1) }))
        .output(OrgDetailSchema),
};
