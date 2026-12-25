import type { RepoBranch } from "@intentic/sandbox-contract/schemas/shared";
import { t } from "@intentic/ui/i18n";
import { branchLabel } from "../../../app/workspaceScope";
import type { Vocabulary } from "../../../workbench/views/vocabulary";

// WHERE A CONVERSATION STARTED FROM A BRANCH PUTS ITS WORK: landed uncommitted onto that branch (AgentSummary.branches), not landed
// in the shared workspace, which stays on its main line. So its land press and its landed line say so, by the branch's
// name, wherever they are drawn.

/** The branch (or branches) a conversation's work lands onto, as one name; undefined for one on the main line. */
const landsOnto = (branches: readonly RepoBranch[] | undefined): string | undefined => {
    if (branches === undefined || branches.length === 0) {
        return undefined;
    }
    return branches.map(branchLabel).join(`, `);
};

/** The land press's words: the vocabulary's own on the main line, its branch wording ("Land to <branch>") for a branch start. */
export const landWord = (branches: readonly RepoBranch[] | undefined, words: Pick<Vocabulary, `land` | `landOnto`>): string => {
    const onto = landsOnto(branches);
    return onto === undefined ? words.land : words.landOnto(onto);
};

/** What a land that moved something says: a branch start's commits onto its branch rather than reaching the workspace. */
export const landedLine = (name: string, branches: readonly RepoBranch[] | undefined, words: Pick<Vocabulary, `landedInto`>): string => {
    const onto = landsOnto(branches);
    return onto === undefined ? words.landedInto(name) : t(`agents.branchStart.committed`, { name, branch: onto });
};

/** "from <repo> · <branch>", the card's note of where a conversation started; undefined for the main line. */
export const startedFrom = (branches: readonly RepoBranch[] | undefined): string | undefined =>
    branches === undefined || branches.length === 0 ? undefined : t(`agents.branchStart.from`, { branch: branches.map(branchLabel).join(`, `) });
