import { accessCovers, accessFolderRefusal } from "@intentic/sandbox-contract/policy/fence-paths";
import { orgSectionRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { accessRefusal, type MemberAccess } from "@intentic/sandbox-contract/schemas/members";
import { orgAdministers } from "@intentic/sandbox-contract/schemas/organisation";
import type { Services } from "../composition.js";
import { assistantsRefusal, givenRoleRefusal, reachableRoles } from "../roles/role-reach.js";

export type AccessCheckDeps = Pick<Services, "roles"> & Partial<Pick<Services, "orgPolicy" | "members" | "accessProfiles">>;

export interface AccessAsked {
    readonly access: MemberAccess;
    // The assistants it names: for a chat, which of those working in its folders; for a home-only person, the role theirs
    // wears. Undefined is every one, or one of their own.
    readonly assistants: readonly string[] | undefined;
    // Whoever is writing it; absent for a request that names nobody (loopback, a panel).
    readonly by: string | undefined;
}

const foldersOf = (see: readonly string[] | undefined, edit: readonly string[] | string | undefined): string[] => [
    ...new Set([...(see ?? []), ...(edit === undefined || typeof edit === "string" ? [] : edit)]),
];

// An organisation holding the folders (`areas`, organisation.ts) hands out only those somebody here already holds; its
// own admins hand out any. The whole workspace is no folder, and stays anyone's to give who runs people and access.
const heldFolderRefusal = async (services: AccessCheckDeps, named: readonly string[], by: string | undefined): Promise<string | undefined> => {
    const policy = await services.orgPolicy?.current();
    const refusal = policy === undefined || orgAdministers(policy, by) ? undefined : orgSectionRefusal(policy, "areas");
    if (refusal === undefined) {
        return undefined;
    }
    const [roster, profiles] = await Promise.all([services.members?.list(), services.accessProfiles?.list()]);
    const held = [...(roster ?? []), ...(profiles ?? [])].flatMap((access) => foldersOf(access.areas, access.edit));
    return accessCovers(held, named) ? undefined : refusal.error;
};

/**
 * Why an access cannot be written, or undefined when it can: asked of a person's own answers and of a shared one alike,
 * since a shared access is a grant several people hold. An access no grant could make on its face, a folder it may not
 * name, a list of assistants that do not work there, or a chat that would have nobody to talk to.
 */
export const refuseAccess = async (services: AccessCheckDeps, { access, assistants, by }: AccessAsked): Promise<string | undefined> => {
    const onItsFace = accessRefusal(access);
    if (onItsFace !== undefined) {
        return onItsFace;
    }
    const named = foldersOf(access.see, access.edit);
    const unnameable = named.map(accessFolderRefusal).find((refusal) => refusal !== undefined) ?? (named.length === 0 ? undefined : await heldFolderRefusal(services, named, by));
    if (unnameable !== undefined) {
        return unnameable;
    }
    const listed = access.agents === "home" ? await givenRoleRefusal(services, assistants) : await assistantsRefusal(services, access.see, assistants);
    if (listed !== undefined) {
        return listed;
    }
    // A chat reaches nothing but its assistants, so one that reaches none would sign somebody in to a chat that answers
    // nothing. Every other way of working has business in a workspace with no card homed in its folders.
    return access.agents === "chat" && !access.manage && (await reachableRoles(services, access.see, assistants)).length === 0
        ? "no assistant works in those folders, so a guest kept to them would have nobody to talk to; give an assistant a starting folder inside one of them"
        : undefined;
};
