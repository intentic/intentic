import { resetSandboxScope } from "@intentic/extension-api";
import { dropCleanBuffers, dropEditBuffers, useEditBuffers } from "./useEditBuffers";

afterEach(() => resetSandboxScope());

// After a save, baseline == on-disk text, so the file-watch echo of the user's own write reconciles to a no-op, while a
// genuine external edit is still told apart. A re-read never clobbers what is being typed.
it(`is dirty from the first edit until its save, whatever is read from disk meanwhile`, () => {
    const edit = useEditBuffers();
    edit.setBaseline(`a.ts`, `one\n`);
    expect(edit.isDirty(`a.ts`)).toBe(false);
    edit.setBuffer(`a.ts`, `two\n`);
    edit.setBaseline(`a.ts`, `external\n`);
    expect([edit.bufferOf(`a.ts`), edit.isDirty(`a.ts`)]).toEqual([`two\n`, true]);
    edit.markSaved(`a.ts`, `two\n`);
    expect([edit.baselineOf(`a.ts`), edit.isDirty(`a.ts`)]).toEqual([`two\n`, false]);
});

// An agent rewrites a file whose tab is open behind another: what it reads on coming back is what the file is.
it(`a buffer nobody typed in follows the file on disk, and stays clean`, () => {
    const edit = useEditBuffers();
    edit.setBaseline(`a.ts`, `one\n`);
    edit.setBaseline(`a.ts`, `rewritten\n`);
    expect([edit.bufferOf(`a.ts`), edit.isDirty(`a.ts`)]).toEqual([`rewritten\n`, false]);
});

// A path names a file in one sandbox's /work; the next sandbox's file at the same path is another file.
it(`a sandbox switch leaves no buffer behind, unsaved edits included`, () => {
    const edit = useEditBuffers();
    edit.setBaseline(`d.ts`, `disk\n`);
    edit.setBuffer(`d.ts`, `edited\n`);
    resetSandboxScope();
    expect([edit.bufferOf(`d.ts`), edit.baselineOf(`d.ts`), [...edit.dirtyPaths.value]]).toEqual([undefined, undefined, []]);
});

// The remote's commits come in with a push, or by following it: nobody pressed that to lose what they were typing.
it(`a tree that moved by itself takes the clean buffers and leaves unsaved typing, still dirty`, () => {
    const edit = useEditBuffers();
    edit.setBaseline(`clean.ts`, `one\n`);
    edit.setBaseline(`typing.ts`, `two\n`);
    edit.setBuffer(`typing.ts`, `two and a half`);
    dropCleanBuffers();
    expect(edit.bufferOf(`clean.ts`)).toBeUndefined();
    expect([edit.bufferOf(`typing.ts`), edit.isDirty(`typing.ts`)]).toEqual([`two and a half`, true]);
    dropEditBuffers();
    expect(edit.bufferOf(`typing.ts`)).toBeUndefined();
});

it(`edits of the same path stay separate across shared, branch and session checkouts`, () => {
    const branch = { repo: `app`, branch: `feature` } as const;
    const [shared, selected, agent] = [useEditBuffers(), useEditBuffers(branch), useEditBuffers({ agent: `session-1` })];
    for (const [edit, text] of [[shared, `shared edit`], [selected, `branch edit`], [agent, `session edit`]] as const) {
        edit.setBaseline(`app/a.ts`, `base`);
        edit.setBuffer(`app/a.ts`, text);
    }
    selected.renamePath(`app/a.ts`, `app/b.ts`);
    expect([shared.bufferOf(`app/a.ts`), agent.bufferOf(`app/a.ts`), selected.bufferOf(`app/b.ts`)]).toEqual([`shared edit`, `session edit`, `branch edit`]);
    dropEditBuffers(branch);
    expect(selected.dirtyPaths.value.size).toBe(0);
    expect([shared.isDirty(`app/a.ts`), agent.isDirty(`app/a.ts`)]).toEqual([true, true]);
});
