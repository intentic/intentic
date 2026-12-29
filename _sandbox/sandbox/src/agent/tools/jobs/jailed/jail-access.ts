import { accessCovers } from "@intentic/sandbox-contract/policy/fence-paths";
import { CredentialReachSchema, memberAccess } from "@intentic/sandbox-contract/schemas/members";
import { CEILING_SWITCHES, intersectCeilings, type ToolCeiling, ToolCeilingSchema } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { z } from "zod";
import { type ChainAlso, type ChainEntry, type PrincipalChainOf, principalsOf } from "../../../../access/principal-chain.js";
import type { Member } from "../../../../auth/auth.js";

/* WHAT A JAIL WAS LET REACH, AND WHETHER ITS CONVERSATION STILL MAY (2026-12-29). A turn's jail is mounted and given its
   credentials once, as it is placed, while access is otherwise read live on every use (access/principal-chain.ts). A
   background job now keeps its jail for as long as it runs, over a restart too, so what the conversation could reach as
   the jail was made is kept beside it, and the jail ends once the conversation may reach less (jailed-jobs.ts). */

const AccessLimitSchema = z.object({
    credentials: z.union([z.literal("all"), CredentialReachSchema]),
    aiAccounts: z.union([z.literal("all"), z.array(z.string())]),
    tools: ToolCeilingSchema.optional(),
    // One person's folders, those they change files in by hand, and the parts of the sandbox they run; absent, every one.
    areas: z.array(z.string()).optional(),
    edit: z.array(z.string()).optional(),
    manages: z.array(z.string()).optional(),
    // How somebody below Full access works here (sandbox-contract AgentAccess), or that they are off the roster; no two
    // are ranked, so any other than the one held before reads as less. Absent, Full access.
    standing: z.string().optional(),
});
type AccessLimit = z.infer<typeof AccessLimitSchema>;

// Every limit the conversation was held to; none is everything.
export const JailAccessSchema = z.array(AccessLimitSchema);
export type JailAccess = z.infer<typeof JailAccessSchema>;

type RosterRow = Pick<Member, "email" | "tier" | "areas" | "agents" | "edit" | "manages">;

export interface JailAccessDeps {
    readonly principalChain: PrincipalChainOf;
    readonly members: { readonly list: () => Promise<readonly RosterRow[]> };
    readonly ownerEmail: () => Promise<string | undefined>;
    readonly agents: { readonly entry: (id: string) => ChainEntry | undefined };
}

// What a roster row holds a person to beside the chain's answers: the folders they reach, and how they work below Full
// access, which is held to nothing here.
const personLimit = (email: string, roster: readonly RosterRow[], owner: string | undefined): AccessLimit | undefined => {
    const row = roster.find((member) => member.email.toLowerCase() === email);
    const access = row === undefined ? undefined : memberAccess(row);
    if (email === owner?.toLowerCase() || access?.manage === true) {
        return undefined;
    }
    const everything = { credentials: "all", aiAccounts: "all" } as const;
    if (access === undefined) {
        return { ...everything, areas: [], edit: [], manages: [], standing: "gone" };
    }
    const { see, edit, manages = [], agents } = access;
    return {
        ...everything,
        ...(see === undefined ? {} : { areas: [...see] }),
        ...(edit === "all" ? {} : { edit: edit === "none" ? [] : [...edit] }),
        manages: [...manages],
        standing: agents,
    };
};

/**
 * What a conversation may reach now, with `also` for whom a turn starting now adds before the conversation latches them;
 * undefined when a file the answer depends on cannot be read, which reaches nothing (principal-chain.ts).
 */
export const jailAccessOf = async (deps: JailAccessDeps, conversationId: string | undefined, also?: ChainAlso): Promise<JailAccess | undefined> => {
    try {
        const [chain, roster, owner] = await Promise.all([deps.principalChain(conversationId, also), deps.members.list(), deps.ownerEmail()]);
        if (chain.kind === "unreadable") {
            return undefined;
        }
        const people = new Set([...principalsOf(deps.agents.entry, conversationId).people, ...(also?.people ?? []).map((email) => email.toLowerCase())]);
        return [
            ...(chain.kind === "open" ? [] : chain.limits.map(({ credentials, aiAccounts, tools }) => ({ credentials, aiAccounts: aiAccounts === "all" ? aiAccounts : [...aiAccounts], ...(tools === undefined ? {} : { tools }) }))),
            ...[...people].flatMap((email) => personLimit(email, roster, owner) ?? []),
        ];
    } catch {
        // a roster that cannot be read is the chain's own unreadable answer.
        return undefined;
    }
};

const holdsAll = (outer: readonly string[], inner: readonly string[]): boolean => inner.every((entry) => outer.includes(entry));

const toolsCover = (now: ToolCeiling | undefined, before: ToolCeiling | undefined): boolean => {
    const held = intersectCeilings(before ?? {}, now ?? {}) ?? {};
    return (
        (held.files ?? "write") === (before?.files ?? "write") &&
        CEILING_SWITCHES.every((shelf) => (held[shelf] === false) === (before?.[shelf] === false)) &&
        (held.extensions === undefined || (before?.extensions !== undefined && holdsAll(held.extensions, before.extensions)))
    );
};

// Whether one limit now allows everything one of the earlier limits did.
const limitCovers = (now: AccessLimit, before: AccessLimit): boolean =>
    (now.credentials === "all" ||
        (before.credentials !== "all" && holdsAll(now.credentials.capabilities, before.credentials.capabilities) && holdsAll(now.credentials.secrets, before.credentials.secrets))) &&
    (now.aiAccounts === "all" || (before.aiAccounts !== "all" && holdsAll(now.aiAccounts, before.aiAccounts))) &&
    toolsCover(now.tools, before.tools) &&
    accessCovers(now.areas, before.areas) &&
    accessCovers(now.edit, before.edit) &&
    (now.manages === undefined || (before.manages !== undefined && holdsAll(now.manages, before.manages))) &&
    (now.standing === undefined || now.standing === before.standing);

const UNLIMITED: AccessLimit = { credentials: "all", aiAccounts: "all" };

/**
 * Whether a conversation may still reach everything it could: each limit held now allows what one limit held before
 * did. Answers no where only several of them together would show it, and for an answer that could not be read.
 */
export const stillCovers = (now: JailAccess | undefined, before: JailAccess): boolean =>
    now !== undefined && now.every((limit) => [UNLIMITED, ...before].some((earlier) => limitCovers(limit, earlier)));
