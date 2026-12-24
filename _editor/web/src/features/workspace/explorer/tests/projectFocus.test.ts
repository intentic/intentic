import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { type ProjectFocus, projectFocusRows, projectIdsOf } from "../projectFocus";

// Pins where the project scope is chosen in the tree: a repository's own row narrows to it, the background widens back.

const repo: WorkspaceTreeEntry = { name: `shop`, path: `shop`, type: `dir`, children: [] };

const focusOn = (current?: string): ProjectFocus & { readonly chosen: (string | undefined)[] } => {
    const chosen: (string | undefined)[] = [];
    return { projects: projectIdsOf([`root`, `shop`, `apps/web`]), current, focus: (project) => chosen.push(project), chosen };
};

describe(`projectFocusRows`, () => {
    it(`offers a repository's row the narrowing, and runs it with that repository`, () => {
        const focus = focusOn();
        const { head, tail } = projectFocusRows(repo, false, focus);
        expect(tail).toEqual([]);
        expect(head).toHaveLength(1);
        head[0]?.command?.({} as never);
        expect(focus.chosen).toEqual([`shop`]);
    });

    it(`widens back from the background while a project is open, and says nothing there otherwise`, () => {
        expect(projectFocusRows(undefined, false, focusOn())).toEqual({ head: [], tail: [] });
        const focus = focusOn(`shop`);
        const { tail } = projectFocusRows(undefined, false, focus);
        expect(tail).toHaveLength(1);
        tail[0]?.command?.({} as never);
        expect(focus.chosen).toEqual([undefined]);
    });
});
