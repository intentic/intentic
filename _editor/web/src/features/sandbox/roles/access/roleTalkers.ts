import { fenceCovers } from "@intentic/sandbox-contract/policy/fence-paths";
import { roleHome } from "@intentic/sandbox-contract/policy/role-home";
import type { Area } from "@intentic/sandbox-contract/schemas/areas";
import { assistantRoleOf, type Member, memberAccess } from "@intentic/sandbox-contract/schemas/members";
import { foldersIn } from "../../../../models/sandbox/access/heldReach";

// WHO MAY TALK TO A ROLE, read off where it starts: nobody picks roles per person, so a person whose folders cover that
// place may (policy/role-home.ts), and the starting folder is the one answer that decides it. Pure, so what the row says
// while a folder is being chosen is tested here.

type AreaFolders = Pick<Area, "id" | "label" | "folders">;

const homeOf = (startIn: string | undefined) => roleHome({ workspace: startIn === undefined ? {} : { startIn } });

/** The areas that hand the role over, for a role that starts in a folder. Empty: only the whole workspace does. */
export const areasReaching = <A extends AreaFolders>(startIn: string | undefined, areas: readonly A[]): A[] =>
    areas.filter((area) => fenceCovers(area.folders, homeOf(startIn)));

type Talker = Pick<Member, "tier" | "agents" | "edit" | "areas" | "assistants" | "manages">;

/** Whether this person's access reaches the role: they run conversations, and it works in the folders they hold. */
export const talksTo = (
    person: Talker,
    role: { readonly id: string; readonly startIn: string | undefined },
    areas: readonly AreaFolders[],
): boolean => {
    const access = memberAccess(person);
    if (access.agents === `off`) {
        return false;
    }
    // Someone with a home conversation alone talks to the one assistant they were given, wherever it starts.
    if (access.agents === `home`) {
        return assistantRoleOf({ ...person, agents: `home` }) === role.id;
    }
    if (access.agents === `chat` && person.assistants !== undefined && !person.assistants.includes(role.id)) {
        return false;
    }
    return fenceCovers(foldersIn(access.see, areas), homeOf(role.startIn));
};
