import { ref } from "vue";
import { setTerminalMeta, terminalMeta } from "../../../models/terminal/terminalMeta";

// A pill's label edits in place: Enter commits, Esc cancels, blur commits, and an empty name resets to the default.

export const usePillRename = () => {
    const renamingName = ref<string | undefined>(undefined);
    const renameDraft = ref(``);
    const beginRename = (name: string): void => {
        renameDraft.value = terminalMeta(name).label ?? ``;
        renamingName.value = name;
    };
    const commitRename = (): void => {
        const name = renamingName.value;
        renamingName.value = undefined;
        // Enter already committed it: the blur of the field unmounting must not commit again.
        if (name !== undefined) {
            setTerminalMeta(name, { label: renameDraft.value.trim() === `` ? undefined : renameDraft.value.trim() });
        }
    };
    const cancelRename = (): void => {
        renamingName.value = undefined;
    };
    return { renamingName, renameDraft, beginRename, commitRename, cancelRename };
};
