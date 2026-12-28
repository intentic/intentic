import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import type { Services } from "../composition.js";
import { revokeHeld } from "../auth/members/revoke-held.js";

/**
 * What follows an organisation's shared accesses as its policy moves: whoever holds one that changed, came or went has
 * what their browser still holds closed, as a save made here closes it (access-profiles.routes.ts), since an open socket
 * and an unspent ticket keep the tier they were opened under. Their rows need nothing: they are read through the access.
 */
export const followOrgAccess = (services: Pick<Services, "members" | "auth" | "wsTickets" | "mediaTickets" | "events">) => {
    let before: ReadonlyMap<string, string> | undefined;
    return async (policy: OrgPolicy | undefined): Promise<void> => {
        const now = new Map((policy?.profiles ?? []).map((profile) => [profile.id, JSON.stringify(profile)]));
        const was = before;
        before = now;
        if (was === undefined) {
            return;
        }
        const moved = new Set([...was.keys(), ...now.keys()].filter((id) => was.get(id) !== now.get(id)));
        if (moved.size === 0) {
            return;
        }
        services.auth?.connections.revokeBots();
        for (const member of await services.members.list()) {
            if (member.profile !== undefined && moved.has(member.profile)) {
                revokeHeld(services, member.email);
            }
        }
    };
};
