import { normalizeProjectId } from "@intentic/sandbox-contract/ids/project-id";
import { REMOTE_REPOS } from "../../fixture/workspace";
import type { Doors } from "../doors";

// The owner's account across their sandboxes, as this one asks after it.
export const accountDoors = {
    // The projects this sandbox's repositories could claim, from their remotes, as Settings ▸ Projects suggests them.
    suggestProjects: () => ({ projects: [...new Set(REMOTE_REPOS.flatMap(({ host, project }) => normalizeProjectId(`${host}/${project}`) ?? []))].toSorted() }),
} satisfies Doors<`account`>;
