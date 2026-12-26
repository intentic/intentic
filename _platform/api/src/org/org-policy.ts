import { AccessProfileSchema } from "@intentic/sandbox-contract/schemas/access-profiles";
import {
    ORG_SECTIONS,
    type OrgAllowance,
    type OrgAsk,
    OrgCeilingSchema,
    OrgConversationsSchema,
    type OrgPolicy,
    type OrgPolicyRules,
    type OrgSection,
    type OrgSectionMode,
    OrgTerminalSchema,
    OrgSectionModeSchema,
    orgPersonPreimage,
    orgSectionMode,
} from "@intentic/sandbox-contract/schemas/organisation";
import { orgMembersOnlyRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { PRESET_GROUPS, PresetGroupSchema } from "@intentic/sandbox-contract/schemas/compliance";
import { PhoneRuleSchema } from "@intentic/sandbox-contract/schemas/phone-rules";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { asksOfSandbox } from "./org-asks.js";
import { adminsOf, ownerAmong } from "./org-holders.js";

/* AN ORGANISATION'S POLICY, as the platform keeps it and hands it to a bound sandbox.
 * The platform is where it is written; the daemon is where it is enforced. Two places here enforce it too, because they
 * act on a sandbox without going through its daemon: the invite routes, which keep the platform's copy of a roster the
 * daemon's Access lock would otherwise only freeze on one side. */

// The rules as stored, read leniently section by section: a section this build does not know is dropped (no route of
// this build belongs to it), and a mode it does not know is read as `locked`, so a newer platform's stricter word is
// never read here as open. Pinned preset groups this build does not know are dropped (it cannot say what they pin), and
// `membersOnly` is on only when it says so. Both are left out while unset, so a policy that uses neither reads, and is
// sent to a daemon, exactly as one written before they existed.
const StoredRulesSchema = z
    .object({
        sections: z.record(z.string(), z.unknown()).catch({}),
        preset: z.array(z.unknown()).catch([]).optional(),
        membersOnly: z.unknown().optional(),
        profiles: z.array(z.unknown()).optional().catch(undefined),
        ceiling: z.unknown().optional(),
        conversations: z.unknown().optional(),
        phoneRules: z.array(z.unknown()).optional().catch(undefined),
        terminal: z.unknown().optional(),
    })
    .catch({ sections: {} });
// The entries of a stored list this build can read, up to `max`: one it cannot is left out on its own, the others still hold.
const readable = <T>(schema: z.ZodType<T>, entries: readonly unknown[], max: number): T[] =>
    entries
        .flatMap((entry) => {
            const parsed = schema.safeParse(entry);
            return parsed.success ? [parsed.data] : [];
        })
        .slice(0, max);

export const rulesOf = (stored: Prisma.JsonValue): OrgPolicyRules => {
    const { sections, preset, membersOnly, profiles, ceiling, conversations, phoneRules, terminal } = StoredRulesSchema.parse(stored);
    const read: Partial<Record<OrgSection, OrgSectionMode>> = {};
    for (const section of ORG_SECTIONS) {
        const mode = sections[section];
        if (mode !== undefined && mode !== null) {
            read[section] = OrgSectionModeSchema.catch(`locked`).parse(mode);
        }
    }
    const rules: OrgPolicyRules = { sections: read };
    const pinned = PRESET_GROUPS.filter((group) => (preset ?? []).some((name) => PresetGroupSchema.safeParse(name).data === group));
    if (pinned.length > 0) {
        rules.preset = pinned;
    }
    if (membersOnly === true) {
        rules.membersOnly = true;
    }
    if (profiles !== undefined) {
        rules.profiles = readable(AccessProfileSchema, profiles, 50);
    }
    const parsedCeiling = OrgCeilingSchema.safeParse(ceiling);
    if (parsedCeiling.success) {
        rules.ceiling = parsedCeiling.data;
    }
    const parsedConversations = OrgConversationsSchema.safeParse(conversations);
    if (parsedConversations.success) {
        rules.conversations = parsedConversations.data;
    }
    if (phoneRules !== undefined) {
        rules.phoneRules = readable(PhoneRuleSchema, phoneRules, 20);
    }
    if (terminal !== undefined && terminal !== null) {
        // A rule this build does not know is the strictest one it does, as an unknown section mode is.
        rules.terminal = OrgTerminalSchema.catch(`admins`).parse(terminal);
    }
    return rules;
};

/** What a new organisation starts with (2026-12-26): only its people on its sandboxes, so somebody taken out of it is out
 * of every sandbox, and terminals its admins' alone, since a shell undoes whatever else a policy holds. Both are the
 * policy page's to change, and an organisation from before keeps what it had. */
export const NEW_ORG_RULES: OrgPolicyRules = { sections: {}, membersOnly: true, terminal: `admins` };

// One organisation member as a bound daemon is handed them (sandbox-contract `people`): a salted digest, never the address.
const orgPersonDigest = (orgId: string, email: string): string => sha256Hex(orgPersonPreimage(orgId, email));

interface PolicyMember {
    readonly email: string;
    readonly role: string;
    readonly createdAt: Date;
}

// The policy as a bound daemon receives it. `members` is the organisation's member list, read only while the rules keep
// sandboxes to the organisation's people; it is sent as digests, sorted, so the same list is the same policy. The admins
// are sent by address: a daemon that let them in puts them on its roster, and they are who its people ask.
const policyOf = (
    org: { readonly id: string; readonly name: string; readonly policy: Prisma.JsonValue; readonly policyVersion: number },
    members: readonly PolicyMember[],
    // The account the sandbox is under, and what was asked from it.
    sandbox: { readonly account: string; readonly allowed: OrgAllowance[]; readonly asks: OrgAsk[] },
): OrgPolicy => {
    const admins = adminsOf(members);
    const policy: OrgPolicy = { orgId: org.id, orgName: org.name, version: org.policyVersion, ...rulesOf(org.policy), admins };
    const owner = ownerAmong(admins, sandbox.account);
    if (owner !== undefined) {
        policy.owner = owner;
    }
    if (sandbox.allowed.length > 0) {
        policy.allowed = sandbox.allowed;
    }
    if (sandbox.asks.length > 0) {
        policy.asks = sandbox.asks;
    }
    if (policy.membersOnly === true) {
        policy.people = members.map((member) => orgPersonDigest(org.id, member.email)).toSorted();
    }
    return policy;
};

// Whether a bound daemon's report says its held copy was tampered with or lost: it asks holding none, or an older edition
// than it reported before, or one past any edition the platform ever issued. Every legitimate path to the first two (a
// bind, a move to another organisation) resets the record first, and the third has none, so what is left is a held file
// deleted, broken, restored from somewhere older or edited, which the console shows. An edit that keeps the edition
// number is not seen here; the answer this report gets replaces it all the same.
const policyWasReset = (recorded: number | null, applied: number | undefined, issued: number): boolean =>
    (applied !== undefined && applied > issued) || (recorded !== null && (applied === undefined || applied < recorded));

// What a daemon's fetch is answered (the ingress `orgPolicy`), recording the edition it says it holds. `undefined` is a
// token with no sandbox row; `null` policy is a personal sandbox.
export const orgPolicyForToken = async (
    prisma: PrismaClient,
    tokenDigest: string,
    applied: number | undefined,
    joined?: boolean,
): Promise<{ readonly policy: OrgPolicy | null; readonly tag: string } | undefined> => {
    const sandbox = await prisma.sandbox.findUnique({
        where: { tokenDigest },
        select: {
            id: true,
            orgPolicyApplied: true,
            orgJoined: true,
            owner: { select: { email: true } },
            org: { select: { id: true, name: true, policy: true, policyVersion: true, members: { select: { email: true, role: true, createdAt: true } } } },
        },
    });
    if (sandbox === null) {
        return undefined;
    }
    // An edition the platform never issued is not one the sandbox holds: recorded as none, so the report that follows the
    // re-sent policy reads as the sandbox catching up, not as a second reset.
    const held = sandbox.org === null || applied === undefined || applied > sandbox.org.policyVersion ? null : applied;
    const reset = sandbox.org !== null && policyWasReset(sandbox.orgPolicyApplied, applied, sandbox.org.policyVersion);
    // Written only when it moved (or a reset is to be recorded): this is asked every few minutes by every bound sandbox.
    const orgJoined = sandbox.org !== null && joined === true;
    if (held !== sandbox.orgPolicyApplied || reset || orgJoined !== sandbox.orgJoined) {
        await prisma.sandbox.update({
            where: { id: sandbox.id },
            data: reset ? { orgPolicyApplied: held, orgJoined, orgPolicyResetAt: new Date() } : { orgPolicyApplied: held, orgJoined },
        });
    }
    const policy =
        sandbox.org === null ? null : policyOf(sandbox.org, sandbox.org.members, { account: sandbox.owner.email, ...(await asksOfSandbox(prisma, sandbox.id, new Date())) });
    return { policy, tag: sha256Hex(JSON.stringify(policy)).slice(0, 32) };
};

/** What every sandbox of an organisation holds its policy ask open for (sandbox/local-wake/wake-signals.ts). */
export const orgSignal = (orgId: string): string => `org:${orgId}`;

// The organisation's row lock, taken first by every admin change (org.routes.ts `asAdmin`): a bind takes the sandbox's
// row lock after it, never before, which is the one order every path that holds both keeps.
export const lockOrganisation = async (tx: Prisma.TransactionClient, orgId: string): Promise<void> => {
    await tx.$queryRaw`SELECT id FROM organisation WHERE id = ${orgId} FOR UPDATE`;
};

// Refuses a platform-side change to a section the sandbox's organisation holds. A personal sandbox passes untouched.
export const refuseWhenOrgHolds = async (prisma: PrismaClient, sandbox: { readonly orgId: string | null }, section: OrgSection): Promise<void> => {
    if (sandbox.orgId === null) {
        return;
    }
    const org = await prisma.organisation.findUnique({ where: { id: sandbox.orgId }, select: { name: true, policy: true } });
    if (org !== null && orgSectionMode(rulesOf(org.policy), section) !== `open`) {
        throw new ORPCError(`FORBIDDEN`, { message: `${org.name} manages who may use this sandbox; ask your organisation's admin.` });
    }
};

// Refuses an invitation the sandbox's daemon would not honour: its organisation keeps its sandboxes to its own people.
// Said here as well, or the person is sent a link that lets them in nowhere.
export const refuseOutsider = async (prisma: PrismaClient, sandbox: { readonly orgId: string | null }, email: string): Promise<void> => {
    if (sandbox.orgId === null) {
        return;
    }
    const org = await prisma.organisation.findUnique({ where: { id: sandbox.orgId }, select: { name: true, policy: true } });
    if (org === null || rulesOf(org.policy).membersOnly !== true) {
        return;
    }
    const seat = await prisma.orgMember.findUnique({ where: { orgId_email: { orgId: sandbox.orgId, email } }, select: { role: true } });
    if (seat === null) {
        throw new ORPCError(`FORBIDDEN`, { message: orgMembersOnlyRefusal({ orgName: org.name }).error });
    }
};
