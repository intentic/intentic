import { accessFence, fenceCovers } from "@intentic/sandbox-contract/policy/fence-paths";
import { roleHome } from "@intentic/sandbox-contract/policy/role-home";
import { assistantRoleOf, type Member, memberAccess } from "@intentic/sandbox-contract/schemas/members";

// WHO MAY TALK TO A ROLE, read off where it starts: nobody picks roles per person, so a person whose folders cover that
// place may (policy/role-home.ts), and the starting folder is the one answer that decides it. Pure, so what the row says
// while a folder is being chosen is tested here.

type Talker = Pick<Member, "tier" | "agents" | "edit" | "areas" | "assistants" | "manages">;

/** Whether this person's access reaches the role: they run conversations, and it works in the folders they hold. */
export const talksTo = (person: Talker, role: { readonly id: string; readonly startIn: string | undefined }): boolean => {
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
    return fenceCovers(accessFence(access.see), roleHome({ workspace: role.startIn === undefined ? {} : { startIn: role.startIn } }));
};
