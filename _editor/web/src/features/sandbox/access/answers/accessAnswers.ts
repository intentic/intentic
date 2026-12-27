import { accessCovers, accessFence } from "@intentic/sandbox-contract/policy/fence-paths";
import { type AccessProfile, profileAccess } from "@intentic/sandbox-contract/schemas/access-profiles";
import { accessRefusal, type AgentAccess, assistantRoleOf, type MemberAccess, tierOf } from "@intentic/sandbox-contract/schemas/members";
import { t } from "@intentic/ui/i18n";

// ONE ACCESS'S ANSWERS, in the shape a shared access stores them (schemas/access-profiles.ts), where an absent answer is
// no limit. A person's own answers, a shared access's and what holds a role are all edited as this, by the same rows
// (AccessRows.vue) and the same rules: what a change to one answer does to the others, what holds a save back, and the
// one word an access is known by. (2026-12-27) Each of the three had its own copy of this, and they had drifted: a
// person's tools were kept and never shown, and a shared access could be saved with nobody to talk to.

export type AccessAnswers = Pick<AccessProfile, "agents" | "areas" | "edit" | "lands" | "credentials" | "aiAccounts" | "tools" | "assistants">;

/** The kinds of thing an access answers for, one row each (AccessRows.vue), in the order they are drawn. */
export const ACCESS_FACETS = [`folders`, `edit`, `assistants`, `connections`, `ai`, `tools`, `extensions`] as const;
export type AccessFacet = (typeof ACCESS_FACETS)[number];

/** What holds a role, and what a person with Full access may still be held to. */
export const ROLE_FACETS: readonly AccessFacet[] = [`folders`, `connections`, `ai`, `tools`, `extensions`];
export const FULL_FACETS: readonly AccessFacet[] = [`connections`, `ai`];

/** Whether an access's conversations run turns at all, and so whether what they may spend means anything. */
export const drivesAgents = (agents: AgentAccess): boolean => agents !== `off`;

/**
 * The rows an access is drawn as. A chat's folders decide which roles it talks to, and it changes no file by hand; what
 * conversations spend is asked while something of it runs (`spends`).
 */
export const facetsOf = ({ agents = `run` }: AccessAnswers, spends: boolean): AccessFacet[] =>
    ACCESS_FACETS.filter((facet) => {
        switch (facet) {
            case `folders`:
                return true;
            case `edit`:
                return agents === `off` || agents === `run`;
            case `assistants`:
                return agents === `chat`;
            default:
                return spends;
        }
    });

/**
 * Another way of working. Chatting is held to folders and home-only to one conversation, so neither changes a file by
 * hand. The assistants listed go with the choice: they name whom a chat may talk to, or the one role an assistant wears.
 */
export const withAgents = (answers: AccessAnswers, agents: AgentAccess): AccessAnswers => ({
    agents,
    ...(agents === (answers.agents ?? `run`) ? {} : { assistants: undefined }),
    ...(agents === `chat` || agents === `home` ? { edit: undefined } : {}),
    ...(agents === `chat` ? { areas: answers.areas ?? [] } : {}),
});

/** Other folders to see. Editing never reaches past them, and a chat keeps only the assistants still `reached` there. */
export const withFolders = (answers: AccessAnswers, areas: string[] | undefined, reached: ReadonlySet<string>): AccessAnswers => {
    const { edit, assistants } = answers;
    return {
        areas,
        ...(areas === undefined || edit === undefined ? {} : { edit: edit === `all` ? [...areas] : edit.filter((folder) => accessCovers(areas, [folder])) }),
        ...(answers.agents === `chat` ? { assistants: assistants?.filter((id) => reached.has(id)) } : {}),
    };
};

// Why an access is held back instead of saved, as the key of the line that says it. A chat needs folders whose assistants
// it talks to; a narrowed answer with nothing ticked admits nothing, which nobody means.
export type AccessProblem = `pickSeeArea` | `pickEditArea` | `chatNeedsArea` | `chatReachesNobody` | `editOutsideSee` | `pickAiAccount`;

export const PROBLEM_LINES: Readonly<Record<AccessProblem, () => string>> = {
    pickSeeArea: () => t(`sandbox.sandboxAccess.pickSeeArea`),
    pickEditArea: () => t(`sandbox.sandboxAccess.pickEditArea`),
    chatNeedsArea: () => t(`sandbox.sandboxAccess.chatNeedsFolder`),
    chatReachesNobody: () => t(`sandbox.sandboxAccess.noRoleWorksHere`),
    editOutsideSee: () => t(`sandbox.sandboxAccess.editOutsideSee`),
    pickAiAccount: () => t(`sandbox.sandboxAccess.pickAiAccount`),
};

/**
 * What is wrong with these answers. `reaches` is how many assistants a chat over them would talk to; undefined where that
 * is not known, which holds nothing back and leaves the sandbox to say.
 */
export const accessProblem = (answers: AccessAnswers, reaches: number | undefined): AccessProblem | undefined => {
    const access = profileAccess(answers);
    if (access.agents === `chat`) {
        if ((answers.areas ?? []).length === 0) {
            return `chatNeedsArea`;
        }
        return reaches === 0 ? `chatReachesNobody` : undefined;
    }
    if (answers.areas?.length === 0) {
        return `pickSeeArea`;
    }
    if (answers.edit !== undefined && answers.edit.length === 0) {
        return `pickEditArea`;
    }
    // An assistant wearing a role it was given runs on what that role's access allows, not on these.
    if (drivesAgents(access.agents) && assistantRoleOf(answers) === undefined && answers.aiAccounts?.length === 0) {
        return `pickAiAccount`;
    }
    return accessRefusal(access) === undefined ? undefined : `editOutsideSee`;
};

/** The one word a person's tile, or a shared access's row, says of what an access does. */
export const ACCESS_WORDS = {
    manages: () => t(`sandbox.sandboxAccess.wordManages`),
    chats: () => t(`sandbox.sandboxAccess.wordChats`),
    homeOnly: () => t(`sandbox.sandboxAccess.wordHomeOnly`),
    edits: () => t(`sandbox.sandboxAccess.wordEdits`),
    runsAgents: () => t(`sandbox.sandboxAccess.wordRunsAgents`),
    sees: () => t(`sandbox.sandboxAccess.wordSees`),
} as const;

export const accessWord = (access: MemberAccess): keyof typeof ACCESS_WORDS => {
    if (!access.manage && access.agents === `home`) {
        return `homeOnly`;
    }
    const tier = tierOf(access);
    return ({ maintainer: `manages`, guest: `chats`, writer: `edits`, collaborator: `runsAgents`, viewer: `sees` } as const)[tier];
};

/** An access's folders as they are read: each by its path. One an older sandbox still names as an area, by that name. */
export const folderNames = (named: readonly string[]): string[] => named.map((entry) => (entry.endsWith(`/`) ? (accessFence([entry])?.[0] ?? entry) : entry));
