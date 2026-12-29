import { profileAccess } from "@intentic/sandbox-contract/schemas/access-profiles";
import { tierOf } from "@intentic/sandbox-contract/schemas/members";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import type { Services } from "../composition.js";
import { revokeHeld } from "../auth/members/revoke-held.js";

/**
 * What follows an organisation's shared accesses as its policy moves: whoever holds one that changed, came or went has
 * what their browser still holds closed, as a save made here closes it (access-profiles.routes.ts), since an open socket
 * and an unspent ticket keep the tier they were opened under. Their rows need nothing: they are read through the access.
 */
export const followOrgAccess = (services: Pick<Services, "members" | "auth" | "wsTickets" | "mediaTickets" | "events" | "logger">) => {
    let before: ReadonlyMap<string, { readonly says: string; readonly tier: MemberTier }> | undefined;
    return async (policy: OrgPolicy | undefined): Promise<void> => {
        const now = new Map((policy?.profiles ?? []).map((profile) => [profile.id, { says: JSON.stringify(profile), tier: tierOf(profileAccess(profile)) }]));
        const was = before;
        before = now;
        if (was === undefined) {
            return;
        }
        const moved = new Set([...was.keys(), ...now.keys()].filter((id) => was.get(id)?.says !== now.get(id)?.says));
        if (moved.size === 0) {
            return;
        }
        services.auth?.connections.revokeBots();
        for (const member of await services.members.list()) {
            if (member.profile !== undefined && moved.has(member.profile)) {
                // Not waited for: a turn it stops may take its time to unwind, and the rest of what follows the policy is behind this.
                void revokeHeld(services, member.email, was.get(member.profile)?.tier).catch((error: Error) =>
                    services.logger.warn({ err: error }, "org policy: what a person held here could not be ended"),
                );
            }
        }
    };
};
