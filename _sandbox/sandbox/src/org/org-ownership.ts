import { join } from "node:path";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { orgAdministers, type OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { Logger } from "pino";
import { z } from "zod";
import type { Member, OwnerStore } from "../auth/auth.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";
import { ORG_POLICY_FIRST_ANSWER_MS, type OrgPolicyHolder } from "./org-policy.js";

/* WHOSE SANDBOX THIS IS ONCE AN ORGANISATION HAS IT (2026-12-26). The platform names the organisation's admins and which
 * of them counts as the owner here (schemas/organisation.ts `admins`, `owner`). This daemon believes it only where the
 * sandbox was given to the organisation from this side, which is what `joined` records:
 *   - its owner said so from inside it (POST /org/join);
 *   - nobody owned it yet when its policy came, as on a computer an organisation's own key set up;
 *   - it is a hosted machine, which the platform holds already.
 * Everywhere else the platform's word opens nothing, as auth.ts has it: a person's own computer added to an organisation
 * is held to its policy and stays theirs alone to open until they let the admins in.
 *
 * Joined, the owner is read off the policy (`orgOwnerStore`) and the admins off it onto the roster (org-roster.ts), so
 * somebody who stops being an admin stops running this sandbox with the policy that says so. The owner file follows
 * (`followOwnership`), for whoever reads it without a policy: `ic` on the host, and the sandbox itself once the
 * organisation gives it up. */

const sameEmail = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const JoinedSchema = z.object({
    orgId: z.string(),
    // Whose word it was; absent where nobody owned the sandbox yet, or the platform holds its machine.
    by: z.string().optional(),
    at: z.string(),
});

export const orgJoinedDocument = defineDocument({
    root: "history",
    path: "identity/org-joined.json",
    portability: "identity",
    note: "The target belongs to an organisation only once its own owner gives it to one.",
    schema: JoinedSchema.partial(),
});

export interface OrgJoined {
    /** Whether this sandbox was given to that organisation, so its admins run it. */
    readonly to: (orgId: string) => Promise<boolean>;
    readonly join: (orgId: string, by: string | undefined) => Promise<void>;
    /** Forgets it, answering whether there was anything to forget. */
    readonly leave: () => Promise<boolean>;
}

export const fileOrgJoined = (historyRoot: string): OrgJoined => {
    // A file that does not read is no word given: the admins wait until the owner gives it again.
    const file = openDocument(orgJoinedDocument, join(historyRoot, orgJoinedDocument.path), { fallback: () => ({}) });
    return {
        to: async (orgId) => (await file.read()).orgId === orgId,
        join: async (orgId, by) => {
            await file.update(() => (by === undefined ? { orgId, at: new Date().toISOString() } : { orgId, by, at: new Date().toISOString() }));
        },
        leave: async () => {
            if ((await file.read()).orgId === undefined) {
                return false;
            }
            await file.update(() => ({}));
            return true;
        },
    };
};

export interface OrgSeat {
    readonly policy: Pick<OrgPolicyHolder, "current" | "waiting" | "settled">;
    readonly joined: Pick<OrgJoined, "to">;
}

/** The policy whose admins run this sandbox now, or undefined while none do. */
export const joinedPolicy = async ({ policy, joined }: { readonly policy: Pick<OrgPolicyHolder, "current">; readonly joined: Pick<OrgJoined, "to"> }): Promise<OrgPolicy | undefined> => {
    const held = await policy.current();
    return held !== undefined && (await joined.to(held.orgId)) ? held : undefined;
};

/**
 * The owner as every door reads it: the one the organisation names, where this sandbox is the organisation's, else the
 * one bound here. A sandbox nobody owns yet waits (bounded) for the platform's first answer since boot, so a computer an
 * organisation just set up is not bound by whoever signs in first.
 */
export const orgOwnerStore = (store: OwnerStore, seat: OrgSeat): OwnerStore => {
    const named = async (): Promise<{ readonly bound: string | undefined; readonly owner: string | undefined }> => {
        const bound = await store.read();
        let policy = await seat.policy.current();
        if (bound === undefined && policy === undefined && seat.policy.waiting()) {
            await seat.policy.settled(ORG_POLICY_FIRST_ANSWER_MS);
            policy = await seat.policy.current();
        }
        const follows = policy?.owner !== undefined && (bound === undefined || (await seat.joined.to(policy.orgId)));
        return { bound, owner: follows ? policy?.owner : undefined };
    };
    return {
        read: async () => {
            const { bound, owner } = await named();
            return owner ?? bound;
        },
        write: (email, options) => store.write(email, options),
        // How the owner bound here signs in is theirs; one the organisation named never did, and signs in as they do on
        // the platform.
        emailSignIn: async () => {
            const { bound, owner } = await named();
            return owner !== undefined && (bound === undefined || !sameEmail(owner, bound)) ? true : ((await store.emailSignIn?.()) ?? false);
        },
    };
};

/** The organisation's other admins as roster rows, over the rows people were granted: they run the sandbox while they are admins. */
export const withOrgAdmins = (members: readonly Member[], policy: OrgPolicy | undefined): Member[] => {
    const admins = (policy?.admins ?? []).filter((email) => policy?.owner === undefined || !sameEmail(email, policy.owner));
    if (policy === undefined || admins.length === 0) {
        return [...members];
    }
    return [
        ...members.filter((member) => !orgAdministers({ admins }, member.email)),
        ...admins.map((email): Member => ({ email: email.toLowerCase(), tier: "maintainer", emailSignIn: true, org: policy.orgName })),
    ];
};

export interface FollowOwnershipDeps {
    readonly joined: OrgJoined;
    // The owner as bound here, never the one read through the policy.
    readonly ownerFile: Pick<OwnerStore, "read" | "write">;
    readonly hosted: boolean;
    // The account a hosted machine is paid from (OWNER_EMAIL), whose it is again when an organisation gives it up.
    readonly account: string | undefined;
    // `was`: the tier they held until now.
    readonly revoke: (email: string, was: MemberTier) => void;
    readonly record: (event: AuditEvent) => void;
    readonly logger: Pick<Logger, "info">;
}

const BY_POLICY = { kind: "system", reason: "organisation policy" } as const;

/** Keeps the owner file, the joined record and what people's browsers hold in step with each policy that arrives. */
export const followOwnership = (deps: FollowOwnershipDeps): ((policy: OrgPolicy | undefined) => Promise<void>) => {
    // Who ran it under the policy before, so somebody who no longer does is signed out rather than left on a socket.
    let ran: readonly string[] = [];
    const ownedBy = async (owner: string, org: string | undefined): Promise<void> => {
        const bound = await deps.ownerFile.read();
        if (bound !== undefined && sameEmail(bound, owner)) {
            return;
        }
        await deps.ownerFile.write(owner, { emailSignIn: true });
        deps.record({ actor: BY_POLICY, action: "owner.change", target: owner, details: { previous: bound ?? "none", org: org ?? "none" } });
        deps.logger.info({ from: bound !== undefined }, "org ownership: the owner changed with the organisation");
        if (bound !== undefined) {
            deps.revoke(bound, "owner");
        }
    };
    const left = (now: readonly string[]): void => {
        for (const email of ran.filter((was) => !now.some((admin) => sameEmail(admin, was)))) {
            deps.revoke(email, "maintainer");
        }
        ran = now;
    };
    return async (policy) => {
        if (policy === undefined) {
            // Given up by the organisation. A hosted machine goes back to the account that pays for it; any other stays
            // with the admin whose account it is under, whom the last policy named and the file already says.
            if ((await deps.joined.leave()) && deps.hosted && deps.account !== undefined) {
                await ownedBy(deps.account, undefined);
            }
            left([]);
            return;
        }
        if (policy.owner === undefined || policy.admins === undefined) {
            // A platform that names nobody, or a held policy that did not read: nothing to follow.
            return;
        }
        if (!(await deps.joined.to(policy.orgId))) {
            if (!deps.hosted && (await deps.ownerFile.read()) !== undefined) {
                left([]);
                return;
            }
            await deps.joined.join(policy.orgId, undefined);
            deps.record({ actor: BY_POLICY, action: "org.join", target: policy.orgName });
        }
        await ownedBy(policy.owner, policy.orgName);
        left(policy.admins);
    };
};
