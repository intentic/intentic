import { sandboxShallowRef, type ShownChanges } from "@intentic/extension-api";

// A set of changed files an extension's view shows over itself (`api.workspace.showChanges`), drawn once by the shell
// (features/workspace/changes/shown/ShownChangesHost.vue). Its files are read from the sandbox on screen, so a switch puts
// it away.
export const shownChanges = sandboxShallowRef<ShownChanges | undefined>(() => undefined);

export const hideChanges = (): void => {
    shownChanges.value = undefined;
};
