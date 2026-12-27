import { accessFence, accessFolder, fenceIntersection } from "@intentic/sandbox-contract/policy/fence-paths";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { CredentialReach } from "@intentic/sandbox-contract/schemas/members";
import { intersectCeilings } from "@intentic/sandbox-contract/schemas/tool-ceiling";

// WHAT SEVERAL ACCESSES LEAVE TOGETHER, as the daemon holds a role to them (a card listed by several is held to all).
// Undefined on any answer is every one, as it is on an access itself; with no access at all every answer is undefined,
// which is a role that reaches whatever the people it works for may.

/** The limits an access puts on whatever holds it, apart from how its people work. */
export type Limits = Pick<AccessProfile, "areas" | "credentials" | "aiAccounts" | "tools">;

/** Two answers held together, where an absent one limits nothing. */
const both = <T>(left: T | undefined, right: T | undefined, meet: (left: T, right: T) => T): T | undefined =>
    left === undefined || right === undefined ? (left ?? right) : meet(left, right);
const shared = (left: readonly string[], right: readonly string[]): string[] => left.filter((entry) => right.includes(entry));

export const heldReach = (held: readonly Limits[]): Limits =>
    held.reduce<Limits>(
        (at, access) => ({
            areas: both(at.areas, access.areas, (left, right) => (fenceIntersection(accessFence(left), accessFence(right)) ?? []).map(accessFolder)),
            credentials: both<CredentialReach>(at.credentials, access.credentials, (left, right) => ({
                capabilities: shared(left.capabilities, right.capabilities),
                secrets: shared(left.secrets, right.secrets),
            })),
            aiAccounts: both(at.aiAccounts, access.aiAccounts, shared),
            tools: intersectCeilings(at.tools, access.tools),
        }),
        {},
    );
