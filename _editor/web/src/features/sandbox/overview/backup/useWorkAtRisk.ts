import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type Audience, useAudience } from "../../../../app/useAudience";
import { here, page } from "../../../../lib/routes/links";
import { problemRepos, problemSentence } from "../../../../models/changes/backup/backupWords";
import { useBackup } from "../../../../models/changes/backup/useBackup";
import type { SandboxAttentionItem } from "../sandboxAttention";
import { useSandboxBackup } from "./useSandboxBackup";
import { useUnbackedWork } from "./useUnbackedWork";

// THE WAYS THIS SANDBOX'S WORK CAN EXIST IN ONE PLACE ONLY, for the attention list (sandboxAttention.ts): no copy on a
// computer of the owner's, no repository it could be pushed to, and a repository whose push something stopped.

// One row a repository whose saved work did not reach its remote (git.backup's `problem`): the problem in a sentence,
// leading to the Changes panel, where its one press is. Named by repository only when there are several.
export const backupItems = (repos: readonly RepoBackup[], audience: Audience): SandboxAttentionItem[] =>
    repos.map((repo): SandboxAttentionItem => {
        const why = repo.problem === undefined ? `` : problemSentence(repo, repo.problem, audience);
        return {
            icon: `cloud-upload`,
            tone: `warning`,
            message: repos.length > 1 ? t(`sandbox.sandboxAttention.notBackedUpIn`, { repo: repo.repo, why }) : t(`sandbox.sandboxAttention.notBackedUp`, { why }),
            to: here(page.workspace(undefined, { query: { panel: `changes` } })),
            kind: `needs`,
        };
    });

export function useWorkAtRisk() {
    // Standing conditions with a tab that resolves them, so rows rather than events.
    const { unbacked: noCopyOffBox } = useSandboxBackup();
    const { unbacked: noRepoRemote } = useUnbackedWork();
    // The same debt already met: a push did not get the work out.
    const { status } = useBackup();
    const { audience } = useAudience();
    return { noCopyOffBox, noRepoRemote, notBackedUp: computed(() => backupItems(problemRepos(status.value), audience.value)) };
}
