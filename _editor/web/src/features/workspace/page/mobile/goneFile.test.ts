import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { effectScope, nextTick, ref } from "vue";
import { useGoneFile } from "./goneFile";

// A link to a file that is not there says so where the file would be, until another file is opened.

const FOLDER = { path: `docs`, type: `dir` } as WorkspaceTreeEntry;

const stage = () => {
    const open = ref<string | undefined>(`docs/plan.md`);
    const folders: string[] = [];
    const scope = effectScope();
    const { missing, onGone } = scope.run(() =>
        useGoneFile(
            () => open.value,
            (path) => (path === FOLDER.path ? FOLDER : undefined),
            (path) => folders.push(path),
        ),
    )!;
    return { open, folders, missing, onGone };
};

it(`says the open file is missing, and not the one opened after it`, async () => {
    const { open, folders, missing, onGone } = stage();
    expect(missing.value).toBeUndefined();
    onGone(`docs/plan.md`);
    expect(missing.value).toBe(`docs/plan.md`);
    expect(folders).toEqual([]);

    open.value = `docs/notes.md`;
    await nextTick();
    expect(missing.value).toBeUndefined();
    open.value = `docs/plan.md`;
    await nextTick();
    expect(missing.value).toBeUndefined();
});

it(`shows the folder a link named instead of a file`, () => {
    const { open, folders, missing, onGone } = stage();
    open.value = `docs`;
    onGone(`docs`);
    expect(folders).toEqual([`docs`]);
    expect(missing.value).toBeUndefined();
});
