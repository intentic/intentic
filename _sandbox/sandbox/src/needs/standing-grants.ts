import { oneLine } from "@intentic/base/one-line";
import { powerSentenceNow } from "@intentic/extension-manifest";
import type { SettingsHook } from "@intentic/sandbox-contract/schemas/approvals";
import { type GrantRevoke, OWNER_GRANT_KINDS, type StandingGrant, StandingGrantSchema, type StandingGrants } from "@intentic/sandbox-contract/schemas/standing-grants";
import { conversationOf, type Grant, type Grants, grantId } from "../grants/grants.js";
import { opt } from "../opt.js";
import { stackGrantOf } from "../secrets/stack-grants/stack-grants.js";

// The yeses still standing (grants/grants.ts), as a person reviews them and takes them back. A release mounts at the
// conversation's next turn; every other yes of a conversation is read as the next request arrives, so taking it back asks
// again there. Of the sandbox's own, a policy line goes from the next turn's judge, a hook set is unapproved from the next
// turn, an extension goes back to waiting for its yes with its processes stopped and its files and settings left where they
// are, and a stack's next deploy is refused.

export interface StandingGrantsDeps {
    readonly grants: Pick<Grants, "read" | "revoke">;
    // These two have more to undo than the record: a set is filed dismissed (guard/hooks/hook-approvals.ts), an extension's
    // processes stop (extensions/extension-removal.ts). Whether there was one to take back.
    readonly revokeHookSet: (digest: string) => Promise<boolean>;
    readonly revokeExtension: (id: string) => Promise<boolean>;
}

// The owner's sites for agents in their browser are theirs alone, below this list's floor: the page that draws them reads
// and changes them through their own route (browser/tools/apps/screen-browser.routes.ts).
type Listed = Exclude<Grant, { readonly kind: "screen-browser" }>;

const listed = async ({ grants }: Pick<StandingGrantsDeps, "grants">, visible: (conversationId: string) => boolean): Promise<{ readonly yeses: readonly Listed[]; readonly unreadable: boolean }> => {
    const read = await grants.read();
    const yeses = read.grants.filter((grant): grant is Listed => {
        const conversationId = conversationOf(grant);
        return grant.kind !== "screen-browser" && (conversationId === undefined || visible(conversationId));
    });
    return { yeses: yeses.toSorted((left, right) => right.at - left.at), unreadable: read.unreadable };
};

// A hook in the daemon's words for a row that holds many: when it runs, which tools it is limited to, and what it runs.
const hookSaid = (hook: SettingsHook): string =>
    oneLine(`${hook.event}${hook.matcher === undefined ? `` : ` (${hook.matcher})`}: ${hook.run}`, 160);

// Everything a yes to many reaches. A power reads as the approval card said it, or as today where it has since been given
// words of its own.
const coversOf = (grant: Listed): string[] | undefined => {
    switch (grant.kind) {
        case "hook-set":
            return grant.hooks.map(hookSaid);
        case "extension":
            return Object.entries(grant.powers).map(([key, kept]) => powerSentenceNow(key, kept));
        case "stack":
            return grant.secrets;
        default:
            return undefined;
    }
};

const shown = (grant: Listed): StandingGrant => StandingGrantSchema.parse({ ...grant, covers: coversOf(grant) });

// The same yeses as an editor from before `grants` reads them.
const asBefore = (yeses: readonly Listed[]): Pick<StandingGrants, "conversations" | "ownerWide" | "stacks"> => ({
    conversations: [...new Set(yeses.flatMap((grant) => conversationOf(grant) ?? []))].map((conversationId) => {
        const own = yeses.filter((grant) => conversationOf(grant) === conversationId);
        const named = (kind: "secret" | "tool") => own.flatMap((grant) => (grant.kind === kind ? [grant.what] : []));
        const last = own.find((grant) => grant.kind !== "release");
        return {
            conversationId,
            installs: own.some((grant) => grant.kind === "install"),
            secrets: named("secret"),
            tools: named("tool"),
            everything: own.some((grant) => grant.kind === "everything"),
            autoApprove: own.some((grant) => grant.kind === "auto-approve"),
            rules: own.flatMap((grant) => (grant.kind === "rule" ? [{ capability: grant.capability, rule: grant.what, said: grant.said }] : [])),
            ...opt("by", last?.by),
            ...opt("updatedAt", last?.at),
            releases: own.flatMap((grant) => (grant.kind === "release" ? [{ subject: grant.what, approvedBy: grant.by, at: grant.at }] : [])),
        };
    }),
    ownerWide: yeses.flatMap((grant): StandingGrants["ownerWide"] => {
        const given = { at: grant.at, ...opt("by", grant.by) };
        switch (grant.kind) {
            case "command-policy":
                return [{ kind: grant.kind, line: grant.what, ...given }];
            case "hook-set":
                return [{ kind: grant.kind, digest: grant.what, hooks: coversOf(grant) ?? [], ...given }];
            case "extension":
                return [{ kind: grant.kind, id: grant.what, powers: coversOf(grant) ?? [], ...given }];
            default:
                return [];
        }
    }),
    stacks: yeses.flatMap((grant) => (grant.kind === "stack" ? [stackGrantOf(grant)] : [])),
});

/** Every yes standing, newest first, but those of conversations this reader may not see. */
export const standingGrants = async (deps: Pick<StandingGrantsDeps, "grants">, visible: (conversationId: string) => boolean): Promise<StandingGrants> => {
    const { yeses, unreadable } = await listed(deps, visible);
    return { grants: yeses.map(shown), ...asBefore(yeses), unreadable: unreadable ? [...OWNER_GRANT_KINDS] : [] };
};

/** Takes one of the yeses this reader is shown back; whether there was one. */
export const revokeGrant = async (deps: StandingGrantsDeps, input: GrantRevoke, visible: (conversationId: string) => boolean): Promise<boolean> => {
    const id = "id" in input ? input.id : grantId(input);
    const grant = (await listed(deps, visible)).yeses.find((yes) => yes.id === id);
    switch (grant?.kind) {
        case undefined:
            return false;
        case "hook-set":
            return deps.revokeHookSet(grant.what);
        case "extension":
            return deps.revokeExtension(grant.what);
        default:
            return (await deps.grants.revoke(id)) !== undefined;
    }
};
