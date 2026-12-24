import { resetSandboxScope } from "@intentic/extension-api";
import { dropCleanBuffers, dropEditBuffers, useEditBuffers } from "./useEditBuffers";

// The contract FileViewer's non-destructive re-read relies on: after a save, baseline == on-disk text, so the
// file-watch echo of the user's OWN write reconciles to a no-op (no flicker, no false "changed on disk"), while a
// genuine external edit (different bytes) is still detectable.
describe(`useEditBuffers`, () => {
    afterEach(() => resetSandboxScope());

    it(`baselineOf returns the last-known-on-disk text, and a save makes it equal the saved value`, () => {
        const edit = useEditBuffers();
        edit.setBaseline(`a.ts`, `one\n`);
        expect(edit.baselineOf(`a.ts`)).toBe(`one\n`);

        // User edits then saves: the reconcile compares the echoed disk read against this baseline.
        edit.setBuffer(`a.ts`, `two\n`);
        expect(edit.isDirty(`a.ts`)).toBe(true);
        edit.markSaved(`a.ts`, `two\n`);

        expect(edit.baselineOf(`a.ts`)).toBe(`two\n`);
        expect(edit.isDirty(`a.ts`)).toBe(false);
        // The save echo re-reads "two\n" from disk === baseline ⇒ reconcile no-op.
        expect(`two\n` === edit.baselineOf(`a.ts`)).toBe(true);
    });

    it(`a genuine external edit differs from the baseline, so the reconcile can detect it`, () => {
        const edit = useEditBuffers();
        edit.setBaseline(`b.ts`, `one\n`);
        // Agent/terminal rewrote the file: the echoed disk read differs from baseline while the buffer is clean.
        expect(`external\n` === edit.baselineOf(`b.ts`)).toBe(false);
        expect(edit.isDirty(`b.ts`)).toBe(false);
    });

    it(`a save echo racing markSaved matches the live buffer, so the reconcile adopts it instead of warning`, () => {
        const edit = useEditBuffers();
        // New file: created empty, then typed into. The upload finished (disk = "typed\n") but markSaved hasn't
        // run yet: the echoed read differs from the baseline while equalling the buffer.
        edit.setBaseline(`c.ts`, ``);
        edit.setBuffer(`c.ts`, `typed\n`);
        expect(`typed\n` === edit.baselineOf(`c.ts`)).toBe(false);
        expect(`typed\n` === edit.bufferOf(`c.ts`)).toBe(true);
        // The reconcile's adoption is markSaved with the disk text: idempotent with the save's own markSaved.
        edit.markSaved(`c.ts`, `typed\n`);
        expect(edit.isDirty(`c.ts`)).toBe(false);
    });

    it(`baselineOf is undefined for an unopened path`, () => {
        expect(useEditBuffers().baselineOf(`never.ts`)).toBeUndefined();
    });

    // A path names a file in one sandbox's /work; the next sandbox's file at the same path is another file.
    it(`a sandbox switch leaves no buffer behind, unsaved edits included`, () => {
        const edit = useEditBuffers();
        edit.setBaseline(`d.ts`, `disk\n`);
        edit.setBuffer(`d.ts`, `edited\n`);

        resetSandboxScope();

        expect(edit.bufferOf(`d.ts`)).toBeUndefined();
        expect(edit.baselineOf(`d.ts`)).toBeUndefined();
        expect([...edit.dirtyPaths.value]).toEqual([]);
    });

    it(`dropping the buffers forgets every path at once, as a moved worktree needs`, () => {
        const edit = useEditBuffers();
        edit.setBaseline(`e.ts`, `one\n`);
        edit.setBuffer(`f.ts`, `two\n`);

        dropEditBuffers();

        expect(edit.bufferOf(`e.ts`)).toBeUndefined();
        expect(edit.bufferOf(`f.ts`)).toBeUndefined();
    });

    // The remote's commits come in with a push, or by following it: nobody pressed that to lose what they were typing.
    it(`a tree that moved by itself takes the clean buffers and leaves unsaved typing, still dirty`, () => {
        const edit = useEditBuffers();
        edit.setBaseline(`clean.ts`, `one\n`);
        edit.setBaseline(`typing.ts`, `two\n`);
        edit.setBuffer(`typing.ts`, `two and a half`);

        dropCleanBuffers();

        expect(edit.bufferOf(`clean.ts`)).toBeUndefined();
        expect(edit.bufferOf(`typing.ts`)).toBe(`two and a half`);
        expect(edit.isDirty(`typing.ts`)).toBe(true);
    });
});


test(`edits of the same path stay separate across shared, branch and session checkouts`, () => {
    const branch = { repo: `app`, branch: `feature` } as const;
    const session = { agent: `session-1` } as const;
    const shared = useEditBuffers();
    const selected = useEditBuffers(branch);
    const agent = useEditBuffers(session);
    for (const edit of [shared, selected, agent]) { edit.setBaseline(`app/a.ts`, `base`); }
    shared.setBuffer(`app/a.ts`, `shared edit`);
    selected.setBuffer(`app/a.ts`, `branch edit`);
    agent.setBuffer(`app/a.ts`, `session edit`);
    selected.renamePath(`app/a.ts`, `app/b.ts`);
    expect(shared.bufferOf(`app/a.ts`)).toBe(`shared edit`);
    expect(agent.bufferOf(`app/a.ts`)).toBe(`session edit`);
    expect(selected.bufferOf(`app/b.ts`)).toBe(`branch edit`);
    dropEditBuffers(branch);
    expect(selected.dirtyPaths.value.size).toBe(0);
    expect(shared.isDirty(`app/a.ts`)).toBe(true);
    expect(agent.isDirty(`app/a.ts`)).toBe(true);
});
