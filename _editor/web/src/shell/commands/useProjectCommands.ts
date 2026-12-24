import { projectScope, setProjectScope } from "../../app/projectScope";
import { projectIdsOf } from "../../features/workspace/explorer/projectFocus";
import { useRepos } from "../../models/workspace/tree/useRepos";
import { PROJECT } from "../../workbench/commands/categories";
import { commandsWhileMounted, registerCommand } from "../../workbench/commands/useCommands";
import { t } from "@intentic/ui/i18n";

// The project scope (app/projectScope.ts) by keyboard: "Project: Show only shop" for every repository under the workspace
// root but the open one, and "Project: Show every project" while one is open. The mouse's way to the same choice is the
// file tree's menu (features/workspace/explorer/projectFocus.ts); neither needs a rail tile.

export function useProjectCommands(): void {
    const { all } = useRepos();
    commandsWhileMounted(
        (rows) =>
            rows.map(({ project, ...row }) =>
                registerCommand({ owner: `builtin`, category: PROJECT, ...row, handler: () => setProjectScope(project) }),
            ),
        () => [
            ...(projectScope.value === undefined
                ? []
                : [{ command: `project.showAll`, title: t(`workspace.workspaceScopeNote.showEverything`), icon: `th-large`, project: undefined }]),
            ...[...projectIdsOf(all.value)]
                .filter((id) => id !== projectScope.value)
                .toSorted((left, right) => left.localeCompare(right))
                .map((id) => ({
                    command: `project.focus.${id}`,
                    title: t(`shell.useProjectCommands.showOnly`, { project: id }),
                    icon: `filter`,
                    project: id,
                })),
        ],
    );
}
