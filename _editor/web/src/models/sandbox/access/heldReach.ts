import { type Fence, fenceIntersection } from "@intentic/sandbox-contract/policy/fence-paths";
import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import type { CredentialReach } from "@intentic/sandbox-contract/schemas/members";
import { intersectCeilings, type ToolCeiling } from "@intentic/sandbox-contract/schemas/tool-ceiling";

// WHAT A ROLE REACHES UNDER THE ACCESS HOLDING IT, every one of them held together as the daemon holds them (a card
// listed by several is held to all). Undefined on any answer is every one, as it is on an access itself; with no access
// at all every answer is undefined, which is a role that reaches whatever the people it works for may.

export interface HeldReach {
    readonly folders: Fence;
    readonly credentials: CredentialReach | undefined;
    readonly aiAccounts: readonly string[] | undefined;
    readonly tools: ToolCeiling | undefined;
}

export type LimitsOf = Pick<AccessProfile, "areas" | "credentials" | "aiAccounts" | "tools">;

const both = (left: readonly string[] | undefined, right: readonly string[] | undefined): readonly string[] | undefined =>
    left === undefined ? right : right === undefined ? left : left.filter((entry) => right.includes(entry));

const spends = (left: CredentialReach | undefined, right: CredentialReach | undefined): CredentialReach | undefined =>
    left === undefined || right === undefined
        ? (left ?? right)
        : {
              capabilities: left.capabilities.filter((id) => right.capabilities.includes(id)),
              secrets: left.secrets.filter((name) => right.secrets.includes(name)),
          };

/** The folders area ids admit, each once; undefined, the whole workspace, stays undefined. An id with no area adds none. */
export const foldersIn = (held: readonly string[] | undefined, areas: readonly Pick<Area, "id" | "folders">[]): Fence =>
    held === undefined ? undefined : [...new Set(held.flatMap((id) => areas.find((area) => area.id === id)?.folders ?? []))];

export const heldReach = (held: readonly LimitsOf[], areas: readonly Pick<Area, "id" | "folders">[]): HeldReach =>
    held.reduce<HeldReach>(
        (at, access) => ({
            folders: fenceIntersection(at.folders, foldersIn(access.areas, areas)),
            credentials: spends(at.credentials, access.credentials),
            aiAccounts: both(at.aiAccounts, access.aiAccounts),
            tools: intersectCeilings(at.tools, access.tools),
        }),
        { folders: undefined, credentials: undefined, aiAccounts: undefined, tools: undefined },
    );
