import { computed } from "vue";
import { useAudience } from "../../../app/useAudience";
import { SHARED_SCOPE } from "../../../app/workspaceScope";
import { useChanges } from "../useChanges";
import { asksNothing, backupLines } from "./backupWords";
import { useBackup } from "./useBackup";

/** Where the saved versions stand against the remote: what a person has to see to, or the one line that asks nothing. */
export const useBackupLines = () => {
    const { audience } = useAudience();
    const backup = useBackup();
    const changes = useChanges(SHARED_SCOPE);
    const lines = computed(() => backupLines(backup.status.value, audience.value, { clean: changes.loaded.value && changes.count.value === 0 }));
    return {
        asking: computed(() => lines.value.filter((line) => !asksNothing(line))),
        settled: computed(() => lines.value.find(asksNothing)),
    };
};
