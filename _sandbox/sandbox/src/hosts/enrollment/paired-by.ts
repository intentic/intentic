import { errorMessage } from "@intentic/base/errors";
import { type GrantedTier, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { rosterCaller, sameEmail } from "../../auth/members/member-caller.js";
import type { Services } from "../../composition.js";
import type { FileGrant, SyncMode } from "../../peers/enrollment.js";

/* A COMPUTER'S ACCESS TO THE FILES IS ITS PERSON'S (2026-12-29). Neither a pairing nor an enrollment said who minted it, so
   somebody taken off the roster, or lowered below what they had paired for, kept a root shell here from their laptop, and a
   pairing they had not spent still let another in. Both name them now, and are honoured as an API key is
   (auth/tokens/control-tokens.ts `minterBound`): only while that person holds the access the mode takes. Nobody named, as in
   every enrollment from before, is let in as it was. What a removal ends is take-back.ts's. */

export type Paired = Pick<FileGrant, "mode" | "mintedBy">;

// The least access each mode is minted at (desktop-sync.routes.ts `pair`).
const MODE_FLOOR = { sync: "maintainer", mirror: "collaborator" } as const satisfies Record<SyncMode, GrantedTier>;

/** Whether somebody at this tier, or off the roster, may have a computer let in under `mode`. */
export const pairsAt = (tier: Parameters<typeof tierAtLeast>[0] | undefined, mode: SyncMode): boolean =>
    tier !== undefined && tierAtLeast(tier, MODE_FLOOR[mode]);

/** Whether a person is let in under `mode` today. The owner is asked for first, whose computers no fault of the roster shuts out. */
const holds = async ({ ownerEmail, members }: Pick<Services, "ownerEmail" | "members">, email: string, mode: SyncMode): Promise<boolean> => {
    const owner = await ownerEmail();
    return (owner !== undefined && sameEmail(owner, email)) || pairsAt(rosterCaller(owner, await members.list(), email)?.tier, mode);
};

/** Why a pairing or an enrollment is not honoured now, in the words its refusal says; undefined while it is. */
export const pairedByProblem = async (
    services: Pick<Services, "ownerEmail" | "members">,
    { mode, mintedBy }: Paired,
): Promise<string | undefined> => {
    if (mintedBy === undefined) {
        return undefined;
    }
    try {
        return (await holds(services, mintedBy, mode)) ? undefined : "whoever paired this computer does not hold the access it was paired for";
    } catch (error) {
        // An owner or a roster nobody could read vouches for nobody, and says nobody is gone either.
        return `who holds access here could not be read: ${errorMessage(error)}`;
    }
};
