import { t } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useOperations } from "../../workbench/operations/operations";
import type { PickedComputerFile } from "./computerFiles";
import { saveComputerFile } from "./computerFileBytes";

// A computer's file saved to the device this page is on. The browser shows the download itself; one the computer refused
// says why here, where it was pressed.

export const useComputerSaves = (computer: () => string) => {
    const saves = useOperations(() => `computer-files/save/${computer()}`);
    return {
        save: async (files: readonly PickedComputerFile[]): Promise<void> => {
            // One after another: each needs a pass of its own, and a browser asks once about several.
            for (const file of files) {
                await saves.run(file.path, {
                    what: t(`sandbox.computerFiles.saving`, { name: file.name }),
                    failed: t(`sandbox.computerFiles.saveFailed`, { name: file.name }),
                    quietWhen: () => true,
                    task: async () => await saveComputerFile(file, file.name),
                });
            }
        },
        saving: (path: string): boolean => saves.at(path)?.state === `running`,
        /** Why the file pressed last was not saved. */
        failure: computed(() => {
            const last = saves.all.value.at(-1);
            return last?.state === `failed` ? last.failure : undefined;
        }),
    };
};
