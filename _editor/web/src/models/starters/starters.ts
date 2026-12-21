import { STARTER_REPO } from "@intentic/sandbox-contract/state/starter";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, ref } from "vue";
import { computerAgents } from "../../client/sandbox/useDaemonRoutes";
import { useChanges } from "../changes/useChanges";
import { usePanels } from "../extensions/usePanels";
import { buildIdeas, buildPrompt } from "./buildIdeas";

// THE TASKS A FIRST RUN CAN PRESS, read off the workspace: the board's first slot offers them (FirstAgentSlot.vue), and so
// does an empty chat where no board stands beside it (features/chat/panel/first/FirstTasks.vue: Home, a phone). They fill
// the composer and never send.

export interface Starter {
    readonly label: string;
    readonly prompt: string;
}

/** What there is to point an agent at: the repositories by name, and how many files are changed and uncommitted. */
export interface StarterFacts {
    readonly repos: readonly string[];
    readonly changes: number;
}

// Concrete sentences to press, not feature names, as a ladder: understand, then a small safe change. With nothing of the
// reader's own to point an agent at, only building something, which needs no code.
// THE SITE SANDBOXES WERE SEEDED WITH UNTIL 2026-12-21 IS NOT THE READER'S CODE: counted as a repository, it had every new
// cloud sandbox offer "Explain this codebase" for a codebase nobody there had written, and the things to build were never
// shown to anybody. The sandboxes that have one keep it. Changed, it is somebody's work like any other.
export const startersFor = ({ repos, changes }: StarterFacts): readonly Starter[] => {
    const own = changes === 0 ? repos.filter((repo) => repo !== STARTER_REPO) : repos;
    if (own.length === 0 && changes === 0) {
        return buildIdeas().map((example) => ({ label: example.label, prompt: buildPrompt(example.idea) }));
    }
    return [
        // Uncommitted work leads when it exists, as the most urgent thing on a workspace that has any.
        ...(changes > 0 ? [{ label: t(`agents.agentsView.reviewMyChanges`), prompt: t(`agents.agentsView.reviewMyUncommittedChanges`) }] : []),
        { label: t(`agents.agentsView.explainCodebase`), prompt: t(`agents.agentsView.explainCodebaseWhatDoes`) },
        { label: t(`agents.agentsView.findSomethingToImprove`), prompt: t(`agents.agentsView.suggestThreeSmallSafe`) },
    ];
};

/** The starters for the workspace on screen, from reads the rail already makes: asking for them fetches nothing more. */
export const useStarters = (): ComputedRef<readonly Starter[]> => {
    const { panels } = usePanels();
    const { count } = useChanges();
    // A folder of this computer is the code to point an agent at, whatever a sandbox's repository list says (local/agents/).
    return computed(() => startersFor({ repos: computerAgents.value ? [`.`] : panels.value.map((panel) => panel.repo), changes: count.value }));
};

// allow(module-state): how many places on this window's screen offer the starters outside a chat, so a chat beside one does not offer them twice
const boards = ref(0);

/** Whether the board's first slot, which offers the same starters, is on screen. */
export const startersOnBoard = computed(() => boards.value > 0);

/** The board's first slot holds the starters while it is drawn; answers the release. */
export const holdStarters = (): (() => void) => {
    boards.value += 1;
    return () => {
        boards.value -= 1;
    };
};
